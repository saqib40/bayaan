import { BayaanError } from '../errors.js';
import { parseFrameRate } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import type { MediaTools } from '../media/tools.js';

export interface ExactVideoInfo {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frameCount: number;
  hasAudio: boolean;
}

/** Parses an inclusive `START-END` frame range (`0-120`, `1734-2093`). */
export function parseFrameRange(raw: string): { start: number; end: number } {
  const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(raw);
  if (!match) {
    throw new BayaanError(`--frames must look like START-END with non-negative integers (got "${raw}").`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
    throw new BayaanError(`--frames START must be <= END (got "${raw}").`);
  }
  return { start, end };
}

/** Control the post-normalization level without re-enabling the limiter's makeup gain. */
export function buildLoudnormFilter(targetLufs: number, truePeakDbfs: number, gainDb = 0, headroomDb = 0): string {
  if (!(targetLufs >= -70 && targetLufs <= -5 && truePeakDbfs >= -9 && truePeakDbfs <= 0)) {
    throw new BayaanError('Mastering needs -70 to -5 LUFS and a true peak between -9 and 0 dBTP.');
  }
  const limit = 10 ** ((truePeakDbfs - headroomDb) / 20);
  // loudnorm can output 192 kHz. Account for alimiter's five-ms lookahead even
  // on the bundled ffmpeg versions without the latency option.
  return [
    `loudnorm=I=${targetLufs}:TP=${truePeakDbfs}:LRA=11`, 'aresample=48000',
    `volume=${gainDb.toFixed(2)}dB`, 'apad=pad_len=239',
    `alimiter=limit=${limit.toFixed(6)}:attack=5:release=50:level=disabled`,
    'atrim=start_sample=239', 'asetpts=PTS-STARTPTS',
  ].join(',');
}

/** Probes exact frame count, dimensions, fps, duration, and audio presence via ffprobe. */
export async function probeExactVideo(tools: MediaTools, file: string): Promise<ExactVideoInfo> {
  const result = await tools.exec(tools.ffprobe, [
    '-v', 'error',
    '-count_frames',
    '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames,duration:format=duration',
    '-of', 'json',
    file,
  ]);
  if (result.exitCode !== 0) {
    throw new BayaanError(`Could not probe "${file}": ${result.stderr.trim() || `exit ${result.exitCode}`}`);
  }
  let parsed: {
    streams?: {
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      nb_frames?: string | number;
      nb_read_frames?: string | number;
      duration?: string | number;
    }[];
    format?: { duration?: string | number };
  };
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
  } catch {
    throw new BayaanError(`ffprobe returned unreadable JSON for "${file}".`);
  }
  const video = parsed.streams?.find((s) => s.codec_type === 'video');
  if (!video?.width || !video?.height) throw new BayaanError(`"${file}" has no video stream.`);
  const fps = parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate);
  if (!fps) throw new BayaanError(`Could not determine frame rate for "${file}".`);
  const duration = Number(parsed.format?.duration ?? video.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new BayaanError(`Could not determine duration for "${file}".`);
  }
  const readCount = Number(video.nb_read_frames);
  const metaCount = Number(video.nb_frames);
  const frameCount =
    Number.isInteger(readCount) && readCount > 0
      ? readCount
      : Number.isInteger(metaCount) && metaCount > 0
        ? metaCount
        : Math.max(1, Math.round(duration * fps));
  return {
    width: video.width,
    height: video.height,
    fps,
    duration: roundSeconds(duration),
    frameCount,
    hasAudio: Boolean(parsed.streams?.some((s) => s.codec_type === 'audio')),
  };
}

/** Picks `libx264` when available in the active ffmpeg, otherwise falls back to `mpeg4`. */
export async function pickVideoEncoderArgs(tools: MediaTools): Promise<string[]> {
  const res = await tools.exec(tools.ffmpeg, ['-hide_banner', '-encoders']);
  if (res.exitCode === 0 && /\blibx264\b/.test(res.stdout)) {
    return ['-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'];
  }
  return ['-c:v', 'mpeg4', '-q:v', '2', '-pix_fmt', 'yuv420p'];
}

/** Checks that a Remotion composition matches the input video's fps, dimensions, and frame count. */
export function assertCompositionMatchesVideo(
  composition: { id: string; fps: number; width: number; height: number; durationInFrames: number },
  video: ExactVideoInfo,
  videoLabel: string,
): string[] {
  const warnings: string[] = [];
  if (composition.width !== video.width || composition.height !== video.height) {
    throw new BayaanError(
      `Resolution mismatch: composition "${composition.id}" is ${composition.width}x${composition.height}, ` +
        `but ${videoLabel} is ${video.width}x${video.height}.`,
    );
  }
  if (Math.abs(composition.fps - video.fps) > 0.05) {
    throw new BayaanError(
      `Frame rate mismatch: composition "${composition.id}" is ${composition.fps} fps, ` +
        `but ${videoLabel} is ${video.fps} fps.`,
    );
  }
  if (composition.durationInFrames !== video.frameCount) {
    warnings.push(
      `Composition "${composition.id}" has ${composition.durationInFrames} frames while ${videoLabel} has ${video.frameCount} frames.`,
    );
  }
  return warnings;
}

/**
 * Builds the ffmpeg `filter_complex` string that splices `[0:v]` (`[0..start-1]` and `[end+1..EOF]`)
 * around `[1:v]` (the rendered patch covering `[start..end]`).
 */
export function buildPatchFilterComplex(start: number, end: number, totalFrames: number): string {
  const parts: string[] = [];
  const concatInputs: string[] = [];
  if (start > 0) {
    parts.push(`[0:v]trim=start_frame=0:end_frame=${start},setpts=PTS-STARTPTS[v0]`);
    concatInputs.push('[v0]');
  }
  parts.push('[1:v]setpts=PTS-STARTPTS[v1]');
  concatInputs.push('[v1]');
  if (end + 1 < totalFrames) {
    parts.push(`[0:v]trim=start_frame=${end + 1},setpts=PTS-STARTPTS[v2]`);
    concatInputs.push('[v2]');
  }
  parts.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0[v]`);
  return parts.join(';');
}

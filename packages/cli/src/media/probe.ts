import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { roundSeconds } from './time.js';
import type { MediaTools } from './tools.js';

const numeric = z.union([z.number(), z.string()]).optional();

const ffprobeStreamSchema = z.looseObject({
  index: z.number(),
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  avg_frame_rate: z.string().optional(),
  r_frame_rate: z.string().optional(),
  duration: numeric,
  sample_rate: numeric,
  channels: z.number().optional(),
  channel_layout: z.string().optional(),
});

const ffprobeOutputSchema = z.looseObject({
  streams: z.array(ffprobeStreamSchema).default([]),
  format: z
    .looseObject({ duration: numeric, format_name: z.string().optional() })
    .optional(),
});

export const audioStreamSchema = z.object({
  index: z.number(),
  codec: z.string().nullable(),
  sampleRate: z.number().nullable(),
  channels: z.number().nullable(),
  channelLayout: z.string().nullable(),
});

export const mediaInfoSchema = z.object({
  duration: z.number(),
  fps: z.number(),
  width: z.number(),
  height: z.number(),
  videoCodec: z.string().nullable(),
  format: z.string().nullable(),
  audioStreams: z.array(audioStreamSchema),
});

export type MediaInfo = z.infer<typeof mediaInfoSchema>;

function toNumber(value: number | string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Parses an ffprobe rate such as "30000/1001" or "25/1". Returns undefined for "0/0" or garbage. */
export function parseFrameRate(rate: string | undefined): number | undefined {
  if (!rate) return undefined;
  const [num, den = '1'] = rate.split('/');
  const value = Number(num) / Number(den);
  return Number.isFinite(value) && value > 0 ? roundSeconds(value) : undefined;
}

/** Converts `ffprobe -print_format json -show_format -show_streams` output into {@link MediaInfo}. */
export function parseProbeOutput(json: string): MediaInfo {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new BayaanError('ffprobe returned output that is not valid JSON.');
  }
  const probe = ffprobeOutputSchema.parse(raw);
  const video = probe.streams.find((stream) => stream.codec_type === 'video');
  if (!video || !video.width || !video.height) throw new BayaanError('Input has no video stream.');

  const fps = parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate);
  if (!fps) throw new BayaanError('Could not determine the frame rate of the video stream.');
  const duration = toNumber(probe.format?.duration) ?? toNumber(video.duration);
  if (!duration || duration <= 0) throw new BayaanError('Could not determine the duration of the video.');

  return mediaInfoSchema.parse({
    duration: roundSeconds(duration),
    fps,
    width: video.width,
    height: video.height,
    videoCodec: video.codec_name ?? null,
    format: probe.format?.format_name ?? null,
    audioStreams: probe.streams
      .filter((stream) => stream.codec_type === 'audio')
      .map((stream) => ({
        index: stream.index,
        codec: stream.codec_name ?? null,
        sampleRate: toNumber(stream.sample_rate) ?? null,
        channels: stream.channels ?? null,
        channelLayout: stream.channel_layout ?? null,
      })),
  });
}

export async function probeMedia(tools: MediaTools, input: string): Promise<MediaInfo> {
  const result = await tools.exec(tools.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input,
  ]);
  if (result.exitCode !== 0) {
    throw new BayaanError(`ffprobe could not read "${input}": ${result.stderr.trim() || `exit ${result.exitCode}`}`);
  }
  return parseProbeOutput(result.stdout);
}

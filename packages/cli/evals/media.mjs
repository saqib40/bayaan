import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';

// Use the same pinned tools for both arms, without importing either build of Bayaan.
const require = createRequire(import.meta.url);
export const binaries = {
  BAYAAN_FFMPEG: require('@ffmpeg-installer/ffmpeg').path,
  BAYAAN_FFPROBE: require('@ffprobe-installer/ffprobe').path,
};
// npm installs without lifecycle scripts can leave bundled ffprobe non-executable.
for (const file of Object.values(binaries)) {
  const { mode } = statSync(file);
  if (process.platform !== 'win32' && !(mode & 0o100)) chmodSync(file, mode | 0o100);
}

export function ffmpeg(args, input) {
  return execFileSync(binaries.BAYAAN_FFMPEG, ['-v', 'error', '-nostdin', ...args], {
    input, maxBuffer: 64 * 1024 * 1024, timeout: 30_000,
  });
}

export function probe(file) {
  return JSON.parse(execFileSync(binaries.BAYAAN_FFPROBE, [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration,color_space,color_primaries,color_transfer',
    '-of', 'json', file,
  ], { timeout: 30_000 })).streams;
}

export function measureRemux(original, output) {
  const video = file => ffmpeg(['-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'data', 'pipe:1']);
  const stream = probe(output).find(s => s.codec_type === 'audio');
  // Measure the decoded export, not the requested settings echoed by remux-audio.
  // loudnorm reports its input measurements as JSON independently of Bayaan's inspect parser.
  const meter = spawnSync(binaries.BAYAAN_FFMPEG, [
    '-nostdin', '-hide_banner', '-i', output, '-map', '0:a:0',
    '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
  ], { encoding: 'utf8', timeout: 30_000 });
  if (meter.error) throw meter.error;
  if (meter.status !== 0) throw new Error(`Cannot measure audio: ${meter.stderr}`);
  const data = JSON.parse(meter.stderr.slice(meter.stderr.lastIndexOf('{')).trim());
  return {
    videoUnchanged: video(original).equals(video(output)),
    duration: Number(stream.duration),
    lufs: Number(data.input_i),
    peak: Number(data.input_tp),
  };
}

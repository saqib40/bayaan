import { execFileSync } from 'node:child_process';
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
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration',
    '-of', 'json', file,
  ], { timeout: 30_000 })).streams;
}

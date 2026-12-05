import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { MetaFile } from '../commands/analyze.js';
import { FFMPEG_BASE_ARGS, type MediaTools } from '../media/tools.js';

/** File extension for stream-copying an audio codec into a standalone file Chrome can play. */
const COPY_EXTENSIONS: Readonly<Record<string, string>> = {
  aac: 'm4a',
  alac: 'm4a',
  mp3: 'mp3',
  opus: 'opus',
  vorbis: 'ogg',
  flac: 'flac',
  pcm_s16le: 'wav',
  pcm_s24le: 'wav',
  pcm_f32le: 'wav',
};

export const AUDIO_BASENAME = 'reference';

export type AudioExtraction =
  | { status: 'none' }
  | { status: 'skipped'; reason: string }
  | { status: 'extracted'; file: string; method: 'copy' | 'aac' };

/**
 * Extracts the first audio stream of the reference video to `<outDir>/reference.<ext>`: a lossless
 * stream copy when the codec has a browser-friendly container, otherwise (or if copying fails) AAC.
 */
export async function extractReferenceAudio(
  tools: Pick<MediaTools, 'ffmpeg' | 'exec'>,
  meta: MetaFile,
  outDir: string,
  source: string = meta.source,
): Promise<AudioExtraction> {
  const stream = meta.audioStreams[0];
  if (!stream) return { status: 'none' };
  if (!(await stat(source).catch(() => undefined))?.isFile()) {
    return { status: 'skipped', reason: `reference video ${source} no longer exists; audio was not extracted` };
  }

  await mkdir(outDir, { recursive: true });
  for (const entry of await readdir(outDir)) {
    if (path.parse(entry).name === AUDIO_BASENAME) await rm(path.join(outDir, entry), { force: true });
  }

  const attempts: { method: 'copy' | 'aac'; ext: string; codec: string[] }[] = [];
  const copyExt = stream.codec ? COPY_EXTENSIONS[stream.codec] : undefined;
  if (copyExt) attempts.push({ method: 'copy', ext: copyExt, codec: ['-c:a', 'copy'] });
  attempts.push({ method: 'aac', ext: 'm4a', codec: ['-c:a', 'aac', '-b:a', '192k'] });

  let lastError = '';
  for (const attempt of attempts) {
    const file = path.join(outDir, `${AUDIO_BASENAME}.${attempt.ext}`);
    const args = [...FFMPEG_BASE_ARGS, '-i', source, '-map', `0:${stream.index}`, '-vn', ...attempt.codec, file];
    const result = await tools.exec(tools.ffmpeg, args);
    if (result.exitCode === 0) return { status: 'extracted', file, method: attempt.method };
    lastError = result.stderr.trim().split(/\r?\n/).slice(-3).join(' ');
    await rm(file, { force: true });
  }
  return { status: 'skipped', reason: `ffmpeg could not extract the reference audio: ${lastError}` };
}

import { lstat, readFile, writeFile } from 'node:fs/promises';
import { BayaanError } from '../errors.js';
import type { FileStatus } from './skills.js';

export const GITIGNORE_HEADER = '# bayaan: regenerable analysis output and third-party reference media';

/** Same entries as the `bayaan new` scaffold (templates/remotion/gitignore.tmpl). */
export const GITIGNORE_ENTRIES: readonly string[] = [
  '.env',
  '.env.local',
  '.env.*.local',
  '.bayaan/reference/*/frames/',
  '.bayaan/reference/*/.palette-samples.rgb',
  '.bayaan/reference/*/.source',
  '.bayaan/reference/*/contact-sheet.jpg',
  '.bayaan/backups/',
  '.bayaan/zoom/',
  '.bayaan/diffs/',
  '.bayaan/renders/',
  '.bayaan/inspect/',
  '.bayaan/transcripts/',
  '.bayaan/sync/',
  'public/audio/reference.*',
  'public/audio/score_bed.wav',
  'public/audio/sfx_stem.wav',
  'public/audio/mix.wav',
  'public/audio/.bayaan-build-*/',
  '.bayaan-edit/',
];

export const GITIGNORE_MEDIA_NOTE = '# Reference videos are third-party media: add their paths here to keep them out of git.';

export interface GitignoreResult {
  status: FileStatus;
  added: string[];
}

/** Appends the bayaan entries missing from `.gitignore` (creating it if needed) as one block. Idempotent. */
export async function ensureGitignore(file: string): Promise<GitignoreResult> {
  const link = await lstat(file).catch(() => undefined);
  if (link?.isSymbolicLink()) throw new BayaanError(`refusing to write through symbolic link: ${file}`);
  const existing = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const present = new Set((existing ?? '').split(/\r?\n/).map((line) => line.trim()));
  const added = GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
  if (added.length === 0) return { status: 'unchanged', added };
  const block = [
    ...(present.has(GITIGNORE_HEADER) ? [] : [GITIGNORE_HEADER]),
    ...added,
    ...(present.has(GITIGNORE_MEDIA_NOTE) ? [] : [GITIGNORE_MEDIA_NOTE]),
  ].join('\n');
  if (existing === undefined) {
    await writeFile(file, `${block}\n`);
    return { status: 'created', added };
  }
  const separator = existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  await writeFile(file, `${existing}${separator}${block}\n`);
  return { status: 'updated', added };
}

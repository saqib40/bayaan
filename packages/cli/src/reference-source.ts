import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { SOURCE_SIDECAR, resolveRecordedSource } from './workspace.js';

async function isFile(target: string): Promise<boolean> {
  return (await stat(target).catch(() => undefined))?.isFile() ?? false;
}

/**
 * Finds the video a reference directory describes. The ignored `.source` sidecar written by `analyze`
 * wins; otherwise the `source` recorded in meta.json is resolved against the reference directory and
 * any fallback roots. Returns null when none of the candidates is a regular file.
 */
export async function resolveReferenceSource(
  referenceDir: string,
  recorded: string | undefined,
  roots: readonly string[] = [],
): Promise<string | null> {
  const candidates: string[] = [];
  const sidecar = await readFile(path.join(referenceDir, SOURCE_SIDECAR), 'utf8').catch(() => undefined);
  if (sidecar?.trim()) candidates.push(resolveRecordedSource(sidecar.trim(), referenceDir));
  if (recorded) {
    candidates.push(resolveRecordedSource(recorded, referenceDir));
    for (const root of roots) candidates.push(resolveRecordedSource(recorded, root));
  }
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

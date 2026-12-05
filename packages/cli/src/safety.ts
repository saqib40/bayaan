import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError } from './errors.js';

/** True when `target` is `root` itself or lives underneath it (after resolving `..`/`.`). */
export function isWithin(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/**
 * Refuses to write, delete or create `target` when any path component below `root` is a symbolic link.
 * `root` itself may be a symlink (a user may have cloned into one); only components Bayaan owns are checked.
 */
export async function assertNoSymlinkWithin(root: string, target: string, action = 'write'): Promise<void> {
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(target);
  if (!isWithin(rootAbs, targetAbs)) {
    throw new BayaanError(`refusing to ${action} outside ${rootAbs}: ${targetAbs}`);
  }
  const relative = path.relative(rootAbs, targetAbs);
  if (relative === '') return;
  let current = rootAbs;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info) break;
    if (info.isSymbolicLink()) {
      throw new BayaanError(`refusing to ${action} through symbolic link: ${current}`);
    }
  }
}

/** Refuses to continue when `root` or any entry below it is a symlink. */
export async function assertNoSymlinksInTree(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isSymbolicLink()) {
      throw new BayaanError(`refusing to copy symbolic link: ${target}`);
    }
    if (entry.isDirectory()) await assertNoSymlinksInTree(target);
  }
}

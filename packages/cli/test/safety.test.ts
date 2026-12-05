import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertNoSymlinkWithin, assertNoSymlinksInTree, isWithin } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let root: string;

beforeEach(() => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  root = mkdtempSync(path.join(tmpRoot, 'safety-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('isWithin', () => {
  it('accepts the root itself and descendants, and rejects siblings and parents', () => {
    expect(isWithin('/project', '/project')).toBe(true);
    expect(isWithin('/project', '/project/src/file.ts')).toBe(true);
    expect(isWithin('/project', '/project/../outside')).toBe(false);
    expect(isWithin('/project', '/project2/file.ts')).toBe(false);
  });
});

describe('assertNoSymlinkWithin', () => {
  it('allows a normal path, including one that does not exist yet', async () => {
    await expect(assertNoSymlinkWithin(root, path.join(root, 'a', 'b.txt'))).resolves.toBeUndefined();
    mkdirSync(path.join(root, 'a'));
    writeFileSync(path.join(root, 'a', 'b.txt'), 'ok');
    await expect(assertNoSymlinkWithin(root, path.join(root, 'a', 'b.txt'), 'delete')).resolves.toBeUndefined();
  });

  it('rejects a path outside the root', async () => {
    await expect(assertNoSymlinkWithin(root, path.join(root, '..', 'outside.txt'))).rejects.toThrow(/outside/);
  });

  it('rejects a symlinked file or directory below the root', async () => {
    const outside = path.join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    symlinkSync(outside, path.join(root, 'linked'));

    await expect(assertNoSymlinkWithin(root, path.join(root, 'linked', 'keep.txt'), 'delete')).rejects.toThrow(/symbolic link/);
  });
});

describe('assertNoSymlinksInTree', () => {
  it('rejects a symlink anywhere in the tree', async () => {
    mkdirSync(path.join(root, 'reference', 'frames'), { recursive: true });
    writeFileSync(path.join(root, 'reference', 'meta.json'), '{}');
    expect(await assertNoSymlinksInTree(path.join(root, 'reference'))).toBeUndefined();

    symlinkSync(path.join(root, 'reference', 'meta.json'), path.join(root, 'reference', 'frames', 'link.jpg'));
    await expect(assertNoSymlinksInTree(path.join(root, 'reference'))).rejects.toThrow(/symbolic link/);
  });
});

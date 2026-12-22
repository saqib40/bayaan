import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { withProjectEdit } from '../src/timeline/project-edit.js';

let root: string;
const file = (name: string) => path.join(root, name);
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bayaan-edit-test-'));
  await writeFile(file('timeline.ts'), 'old timing');
  await writeFile(file('mix.wav'), 'old audio');
});
afterEach(async () => rm(root, { recursive: true, force: true }));

it('restores old files and removes new outputs if a later rename fails', async () => {
  await expect(withProjectEdit(root, false, async edit => {
    await edit.replace('timeline.ts', 'new timing');
    const generated = path.join(edit.temp, 'bed.wav');
    await writeFile(generated, 'new bed');
    edit.publish('bed.wav', generated);
    edit.publish('mix.wav', path.join(edit.temp, 'missing.wav'));
  })).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readdir(root)).sort()).toEqual(['mix.wav', 'timeline.ts']);
  expect(await readFile(file('timeline.ts'), 'utf8')).toBe('old timing');
  expect(await readFile(file('mix.wav'), 'utf8')).toBe('old audio');
});

it('refuses competing edits and preserves changes made outside the CLI while rendering', async () => {
  await expect(withProjectEdit(root, false, async edit => {
    await edit.read('timeline.ts');
    await edit.replace('timeline.ts', 'generated');
    await expect(withProjectEdit(root, false, async () => {})).rejects.toThrow(/in progress/);
    await writeFile(file('timeline.ts'), 'manual');
  })).rejects.toThrow(/changed during/);
  expect(await readFile(file('timeline.ts'), 'utf8')).toBe('manual');
});

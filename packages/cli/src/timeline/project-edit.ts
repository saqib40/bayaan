import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectFile } from '../audio/licenses.js';
import { BayaanError } from '../errors.js';

export interface ProjectEdit {
  temp: string;
  read(file: string): Promise<string>;
  replace(file: string, contents: string): Promise<void>;
  publish(file: string, staged: string): void;
}

/** Audio and timeline share a writer lock. Preview renders outside the project.
 * Keep the old files until every replacement succeeds, including on Windows. */
export async function withProjectEdit<T>(root: string, preview: boolean, prepare: (edit: ProjectEdit) => Promise<T>) {
  const temp = preview ? await mkdtemp(path.join(tmpdir(), 'bayaan-preview-')) : path.join(root, '.bayaan-edit');
  if (!preview) {
    await mkdir(temp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      throw new BayaanError('Another edit is in progress. If interrupted, check .bayaan-edit for backups before removing it.');
    });
  }
  const inputs = new Map<string, string>();
  const files = new Map<string, string>();
  function publish(file: string, staged: string) {
    projectFile(root, file);
    if (files.has(file)) throw new BayaanError(`Duplicate edit output: ${file}`);
    files.set(file, staged);
  }
  let cleanup = true;
  try {
    const result = await prepare({
      temp, publish,
      async read(file) {
        const text = await readFile(projectFile(root, file), 'utf8');
        inputs.set(file, text);
        return text;
      },
      async replace(file, contents) {
        const staged = path.join(temp, `edit-${files.size}`);
        const mode = (await lstat(projectFile(root, file))).mode;
        await writeFile(staged, contents, { mode });
        publish(file, staged);
      },
    });
    if (preview || !files.size) return result;
    for (const [file, original] of inputs) {
      if (await readFile(projectFile(root, file), 'utf8') !== original) {
        throw new BayaanError(`${file} changed during the edit. Retry on the current project.`);
      }
    }
    const undo: Array<() => Promise<void>> = [];
    try {
      for (const [file, staged] of files) {
        const target = projectFile(root, file);
        const backup = path.join(temp, 'previous', file);
        await mkdir(path.dirname(target), { recursive: true });
        await mkdir(path.dirname(backup), { recursive: true });
        try {
          await rename(target, backup);
          undo.push(() => rename(backup, target));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        await rename(staged, target);
        undo.push(() => rm(target, { force: true }));
      }
    } catch (error) {
      for (const restore of undo.reverse()) {
        await restore().catch(() => { cleanup = false; });
      }
      if (!cleanup) throw new BayaanError('Rollback incomplete; recover previous files from .bayaan-edit/previous.', undefined, { cause: error });
      throw error;
    }
    return result;
  } finally {
    if (cleanup) await rm(temp, { recursive: true, force: true });
  }
}

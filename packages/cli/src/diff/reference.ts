import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { resolveReferenceSource } from '../reference-source.js';
import { displayPath, referenceDir, slugify } from '../workspace.js';

export interface ReferenceVideo {
  /** Analyzed reference name, or null when `--ref` pointed straight at a video file. */
  name: string | null;
  video: string;
}

const referenceMetaSchema = z.looseObject({ source: z.string().optional() });

async function isFile(target: string): Promise<boolean> {
  return (await stat(target).catch(() => undefined))?.isFile() ?? false;
}

async function listReferences(root: string): Promise<string[]> {
  const entries = await readdir(path.join(root, '.bayaan', 'reference'), { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && (await isFile(path.join(root, '.bayaan', 'reference', entry.name, 'meta.json')))) names.push(entry.name);
  }
  return names;
}

async function videoFromMeta(name: string, metaPath: string, cwd: string): Promise<ReferenceVideo> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    throw new BayaanError(`${displayPath(metaPath, cwd)} is not valid JSON; re-run \`bayaan analyze\`.`);
  }
  const source = referenceMetaSchema.safeParse(raw).data?.source;
  if (!source) {
    throw new BayaanError(
      `${displayPath(metaPath, cwd)} does not record the reference video; re-run \`bayaan analyze <video> --name ${name}\` or pass --ref <video>.`,
    );
  }
  const searchRoots = [cwd, path.dirname(cwd), path.join(cwd, name), path.join(path.dirname(cwd), name)];
  const video = await resolveReferenceSource(path.dirname(metaPath), source, searchRoots);
  if (!video) {
    throw new BayaanError(
      `Reference video for "${name}" (${source}) was not found; pass --ref <video> or re-run \`bayaan analyze\`.`,
    );
  }
  return { name, video };
}

/**
 * Resolves `--ref`: an existing video file is used as-is; otherwise it names an analyzed reference whose
 * `meta.json` records the source video. Each root's `.bayaan/reference/` is searched in order. Without `--ref`
 * the only analyzed reference is used.
 */
export async function resolveReferenceVideo(ref: string | undefined, roots: readonly string[], cwd: string): Promise<ReferenceVideo> {
  const uniqueRoots = [...new Set(roots.map((root) => path.resolve(root)))];
  if (ref !== undefined && (await isFile(path.resolve(cwd, ref)))) return { name: null, video: path.resolve(cwd, ref) };

  if (ref !== undefined) {
    const name = slugify(ref);
    if (!name) throw new BayaanError(`--ref "${ref}" is neither a video file nor a reference name.`);
    for (const root of uniqueRoots) {
      const meta = path.join(referenceDir(name, root), 'meta.json');
      if (await isFile(meta)) return videoFromMeta(name, meta, cwd);
    }
    const available = [...new Set((await Promise.all(uniqueRoots.map(listReferences))).flat())].sort();
    throw new BayaanError(
      `--ref "${ref}" is not a video file and no analyzed reference "${name}" exists` +
        (available.length > 0 ? ` (available: ${available.join(', ')}).` : '; run `bayaan analyze <video>` first.'),
    );
  }

  const found: { name: string; meta: string }[] = [];
  for (const root of uniqueRoots) {
    for (const name of await listReferences(root)) {
      if (!found.some((item) => item.name === name)) found.push({ name, meta: path.join(referenceDir(name, root), 'meta.json') });
    }
  }
  const [only, second] = found;
  if (!only) throw new BayaanError('No analyzed reference found; run `bayaan analyze <video>` first or pass --ref <video>.');
  if (second) {
    throw new BayaanError(`Several references are analyzed (${found.map((f) => f.name).sort().join(', ')}); pick one with --ref <name>.`);
  }
  return videoFromMeta(only.name, only.meta, cwd);
}

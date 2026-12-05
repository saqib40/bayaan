import { cp, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { beatsFileSchema, type BeatsFile } from '../analysis/beats.js';
import { paletteFileSchema, type PaletteFile } from '../analysis/palette.js';
import { scenesFileSchema, type ScenesFile } from '../analysis/scenes.js';
import { metaFileSchema, type MetaFile } from '../commands/analyze.js';
import { BayaanError } from '../errors.js';
import { resolveReferenceSource } from '../reference-source.js';
import { assertNoSymlinksInTree } from '../safety.js';
import { displayPath, referenceDir, slugify } from '../workspace.js';

export interface ResolvedReference {
  name: string;
  /** Where the reference lives (or will live, after copying) inside the project. */
  dir: string;
  /** Reference workspace to copy into the project, or null when the project already has it. */
  copyFrom: string | null;
}

export interface ReferenceData {
  meta: MetaFile;
  scenes: ScenesFile;
  beats: BeatsFile | null;
  palette: PaletteFile | null;
  /** Absolute frame directory (`frames/<fps>`) with the highest sample rate, or null. */
  framesDir: string | null;
  frameNames: string[];
  /** Absolute path of the reference video when it can still be found, or null. */
  source: string | null;
}

async function isDirectory(target: string): Promise<boolean> {
  return (await stat(target).catch(() => undefined))?.isDirectory() ?? false;
}

async function hasReference(dir: string): Promise<boolean> {
  return (await stat(path.join(dir, 'meta.json')).catch(() => undefined))?.isFile() ?? false;
}

async function listReferences(root: string): Promise<string[]> {
  const entries = await readdir(path.join(root, '.bayaan', 'reference'), { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/**
 * Resolution rule for `--from-ref <name>`: the project's own `.bayaan/reference/<name>/` wins; otherwise
 * the reference is taken from the current directory's `.bayaan/reference/<name>/` and copied into the
 * project so it is self-contained. Throws when neither exists.
 */
export async function resolveReference(rawName: string, projectDir: string, cwd: string): Promise<ResolvedReference> {
  const name = slugify(rawName);
  if (!name) throw new BayaanError(`--from-ref "${rawName}" must contain at least one letter or digit.`);
  const dir = referenceDir(name, projectDir);
  if (await hasReference(dir)) return { name, dir, copyFrom: null };

  const fromCwd = referenceDir(name, cwd);
  if (path.resolve(fromCwd) !== path.resolve(dir) && (await hasReference(fromCwd))) {
    return { name, dir, copyFrom: fromCwd };
  }

  const roots = [...new Set([projectDir, cwd].map((root) => path.resolve(root)))];
  const available = [...new Set((await Promise.all(roots.map(listReferences))).flat())].sort();
  const searched = roots.map((root) => displayPath(referenceDir(name, root), cwd)).join(' or ');
  throw new BayaanError(
    `Reference "${name}" not found in ${searched}. ` +
      (available.length > 0
        ? `Available: ${available.join(', ')}.`
        : 'Run `bayaan analyze <video> --name ' + name + '` first.'),
  );
}

export async function copyReference(from: string, to: string): Promise<void> {
  await assertNoSymlinksInTree(from);
  await cp(from, to, { recursive: true, force: true });
}

async function readJson<T>(dir: string, file: string, schema: z.ZodType<T>, required: boolean): Promise<T | null> {
  const target = path.join(dir, file);
  const text = await readFile(target, 'utf8').catch(() => undefined);
  if (text === undefined) {
    if (required) throw new BayaanError(`Reference is missing ${file} (${target}); re-run \`bayaan analyze\`.`);
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BayaanError(`Reference file ${target} is not valid JSON; re-run \`bayaan analyze\`.`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BayaanError(`Reference file ${target} does not match the expected format; re-run \`bayaan analyze\`.`);
  }
  return parsed.data;
}

/** Reads the analysis written by `bayaan analyze` from a reference directory. */
export async function loadReference(dir: string): Promise<ReferenceData> {
  const meta = (await readJson(dir, 'meta.json', metaFileSchema, true)) as MetaFile;
  const scenes = (await readJson(dir, 'scenes.json', scenesFileSchema, true)) as ScenesFile;
  const beats = await readJson(dir, 'beats.json', beatsFileSchema, false);
  const palette = await readJson(dir, 'palette.json', paletteFileSchema, false);

  const framesRoot = path.join(dir, 'frames');
  const rates = (await readdir(framesRoot, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && Number.isFinite(Number(entry.name)))
    .map((entry) => entry.name)
    .sort((a, b) => Number(b) - Number(a));
  const framesDir = rates[0] === undefined ? null : path.join(framesRoot, rates[0]);
  const frameNames = framesDir && (await isDirectory(framesDir)) ? (await readdir(framesDir)).sort() : [];
  const source = await resolveReferenceSource(dir, meta.source);
  return { meta, scenes, beats, palette, framesDir, frameNames, source };
}

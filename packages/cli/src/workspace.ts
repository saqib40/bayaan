import path from 'node:path';

/** Name of the Bayaan workspace directory at the project root. */
export const WORKSPACE_DIR = '.bayaan';

/** Ignored sidecar holding the absolute path of a reference video, kept out of the tracked meta.json. */
export const SOURCE_SIDECAR = '.source';

/** Resolves a path recorded in meta.json (absolute, or relative with either slash style). */
export function resolveRecordedSource(source: string, baseDir: string): string {
  if (path.isAbsolute(source)) return path.resolve(source);
  return path.resolve(baseDir, ...source.split(/[\\/]+/).filter(Boolean));
}

export function workspaceRoot(cwd: string = process.cwd()): string {
  return path.join(cwd, WORKSPACE_DIR);
}

/** `.bayaan/reference/<name>/` for an analyzed reference video. `name` must already be a slug. */
export function referenceDir(name: string, cwd: string = process.cwd()): string {
  return path.join(workspaceRoot(cwd), 'reference', name);
}

/** Windows reserves these names for devices, with or without an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * Converts arbitrary text (e.g. a video file name) into a filesystem-safe slug:
 * lowercase ASCII letters, digits and single hyphens. Returns '' when nothing usable remains.
 */
export function slugify(text: string, maxLength = 64): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, maxLength)
    .replace(/^-+|-+$/g, '');
  return WINDOWS_RESERVED.test(slug) ? `ref-${slug}` : slug;
}

/** Default reference name for a video path: the slug of its file name without extension. */
export function referenceNameFor(videoPath: string): string {
  const base = path.basename(videoPath, path.extname(videoPath));
  return slugify(base) || 'reference';
}

/** Path relative to `cwd` with forward slashes, for stable human/JSON output across platforms. */
export function displayPath(target: string, cwd: string = process.cwd()): string {
  const relative = path.relative(cwd, target);
  return (relative === '' ? '.' : relative).split(path.sep).join('/');
}

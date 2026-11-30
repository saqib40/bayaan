import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MissingDependencyError } from '../errors.js';
import { exec as defaultExec, type ExecFn } from './run.js';

/** ffmpeg filters every Bayaan command relies on. A system ffmpeg lacking any of them is skipped. */
export const REQUIRED_FILTERS = ['select', 'tile', 'scale'] as const;
/** Filters that improve results when present but are not required. */
export const OPTIONAL_FILTERS = ['scdet'] as const;

export type ToolName = 'ffmpeg' | 'ffprobe';
export type BinarySource = 'env' | 'system' | 'bundled';

export interface ResolvedBinary {
  path: string;
  source: BinarySource;
  version: string;
}

export interface ResolveDeps {
  env: Record<string, string | undefined>;
  findOnPath: (name: string) => string | undefined;
  exec: ExecFn;
  fileExists: (filePath: string) => boolean;
  bundledPath: (tool: ToolName) => string | undefined;
  log: (message: string) => void;
}

export const ENV_VARS: Record<ToolName, string> = {
  ffmpeg: 'BAYAAN_FFMPEG',
  ffprobe: 'BAYAAN_FFPROBE',
};

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Locates an executable on PATH without spawning a shell. Honours PATHEXT on Windows. */
export function findOnPath(
  name: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  fileExists: (filePath: string) => boolean = isFile,
): string | undefined {
  const isWindows = platform === 'win32';
  const pathKey = Object.keys(env).find((key) => (isWindows ? key.toUpperCase() === 'PATH' : key === 'PATH'));
  const pathValue = pathKey ? env[pathKey] : undefined;
  if (!pathValue) return undefined;
  const pathApi = isWindows ? path.win32 : path.posix;
  const extensions = isWindows
    ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
    : [''];
  for (const dir of pathValue.split(isWindows ? ';' : ':')) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = pathApi.join(dir.replace(/^"(.*)"$/, '$1'), name + ext);
      if (fileExists(candidate)) return candidate;
    }
  }
  return undefined;
}

const require = createRequire(import.meta.url);

function defaultBundledPath(tool: ToolName): string | undefined {
  try {
    const candidate =
      tool === 'ffmpeg'
        ? (require('ffmpeg-static') as string | null)
        : (require('ffprobe-static') as { path?: string }).path;
    return candidate ?? undefined;
  } catch {
    return undefined;
  }
}

function defaultDeps(): ResolveDeps {
  return {
    env: process.env,
    findOnPath: (name) => findOnPath(name),
    exec: defaultExec,
    fileExists: existsSync,
    bundledPath: defaultBundledPath,
    log: () => undefined,
  };
}

export function parseVersion(output: string): string | undefined {
  return /^\S+ version (\S+)/m.exec(output)?.[1];
}

/** Parses `ffmpeg -hide_banner -filters` output into the set of filter names. */
export function parseFilters(output: string): Set<string> {
  const names = new Set<string>();
  const lines = output.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().startsWith('---'));
  for (const line of lines.slice(start + 1)) {
    const match = /^\s*[A-Z.|]{2,3}\s+(\S+)\s+\S+->\S+/.exec(line);
    if (match?.[1]) names.add(match[1]);
  }
  return names;
}

export async function listFilters(ffmpegPath: string, exec: ExecFn = defaultExec): Promise<Set<string>> {
  const result = await exec(ffmpegPath, ['-hide_banner', '-filters']);
  return result.exitCode === 0 ? parseFilters(result.stdout) : new Set();
}

/** Reports availability of every required and optional filter for the given ffmpeg. */
export async function checkFilters(
  ffmpegPath: string,
  exec: ExecFn = defaultExec,
): Promise<Record<string, boolean>> {
  const available = await listFilters(ffmpegPath, exec);
  return Object.fromEntries([...REQUIRED_FILTERS, ...OPTIONAL_FILTERS].map((name) => [name, available.has(name)]));
}

async function probeVersion(binaryPath: string, exec: ExecFn): Promise<string | undefined> {
  try {
    const result = await exec(binaryPath, ['-version']);
    if (result.exitCode !== 0) return undefined;
    return parseVersion(result.stdout) ?? 'unknown';
  } catch {
    return undefined;
  }
}

async function hasRequiredFilters(ffmpegPath: string, exec: ExecFn): Promise<string[]> {
  const available = await listFilters(ffmpegPath, exec);
  return REQUIRED_FILTERS.filter((name) => !available.has(name));
}

const INSTALL_HINT =
  'Reinstall bayaan allowing the ffmpeg-static install script (e.g. `npm install --allow-scripts=ffmpeg-static`), ' +
  'install ffmpeg on your PATH, or set BAYAAN_FFMPEG / BAYAAN_FFPROBE.';

/**
 * Resolves a usable ffmpeg or ffprobe binary.
 * Order: BAYAAN_FFMPEG / BAYAAN_FFPROBE env var (must exist) → capable system binary on PATH → bundled static binary.
 */
export async function resolveBinary(tool: ToolName, overrides: Partial<ResolveDeps> = {}): Promise<ResolvedBinary> {
  const deps: ResolveDeps = { ...defaultDeps(), ...overrides };
  const envVar = ENV_VARS[tool];

  const fromEnv = deps.env[envVar];
  if (fromEnv) {
    if (!deps.fileExists(fromEnv)) {
      throw new MissingDependencyError(`${envVar} points to "${fromEnv}", which does not exist.`);
    }
    const version = await probeVersion(fromEnv, deps.exec);
    if (!version) {
      throw new MissingDependencyError(`${envVar} points to "${fromEnv}", which could not be executed.`);
    }
    return { path: fromEnv, source: 'env', version };
  }

  const systemPath = deps.findOnPath(tool);
  if (systemPath) {
    const version = await probeVersion(systemPath, deps.exec);
    if (!version) {
      deps.log(`System ${tool} at ${systemPath} could not be executed; falling back to bundled binary.`);
    } else {
      const missing = tool === 'ffmpeg' ? await hasRequiredFilters(systemPath, deps.exec) : [];
      if (missing.length === 0) return { path: systemPath, source: 'system', version };
      deps.log(`System ffmpeg at ${systemPath} lacks filters [${missing.join(', ')}]; falling back to bundled binary.`);
    }
  }

  const bundled = deps.bundledPath(tool);
  if (!bundled || !deps.fileExists(bundled)) {
    throw new MissingDependencyError(`No usable ${tool} found. ${INSTALL_HINT}`);
  }
  const version = await probeVersion(bundled, deps.exec);
  if (!version) {
    throw new MissingDependencyError(`Bundled ${tool} at "${bundled}" could not be executed. ${INSTALL_HINT}`);
  }
  return { path: bundled, source: 'bundled', version };
}

export const resolveFfmpeg = (overrides?: Partial<ResolveDeps>) => resolveBinary('ffmpeg', overrides);
export const resolveFfprobe = (overrides?: Partial<ResolveDeps>) => resolveBinary('ffprobe', overrides);

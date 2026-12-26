import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { MissingDependencyError } from '../errors.js';
import { exec as defaultExec, type ExecFn } from './run.js';

/** ffmpeg filters every Bayaan command relies on. A system ffmpeg lacking any of them is skipped. */
export const REQUIRED_FILTERS = ['select', 'tile', 'scale'] as const;
/** Filters that improve results when present but are not required. */
export const OPTIONAL_FILTERS = [
  'scdet',
  'drawtext',
  'lut3d',
  'vignette',
  'noise',
  'eq',
  'blend',
  'xfade',
  'colorkey',
  'lumakey',
  'alphamerge',
  'alphaextract',
  'despill',
  'scale2ref',
] as const;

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
  /** Returns a runnable path for a bundled binary (repairing a missing exec bit), or undefined if impossible. */
  makeExecutable: (filePath: string) => string | undefined;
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

/** npm packages whose per-platform optionalDependencies ship the bundled binaries (no install scripts needed). */
export const BUNDLED_PACKAGES: Record<ToolName, string> = {
  ffmpeg: '@ffmpeg-installer/ffmpeg',
  ffprobe: '@ffprobe-installer/ffprobe',
};

export interface BundledLookup {
  platform: NodeJS.Platform;
  arch: string;
  /** Resolves a package's package.json path, or undefined when the package is not installed. */
  resolvePackageJson: (packageName: string) => string | undefined;
  fileExists: (filePath: string) => boolean;
}

/** Name of the per-platform package carrying the binary, e.g. `@ffprobe-installer/darwin-arm64`. */
export function bundledPlatformPackage(tool: ToolName, platform: string, arch: string): string {
  return `@${tool}-installer/${platform}-${arch}`;
}

/** Locates the bundled binary inside the installed per-platform package, if any. */
export function findBundledBinary(tool: ToolName, lookup: BundledLookup): string | undefined {
  const packageJson = lookup.resolvePackageJson(bundledPlatformPackage(tool, lookup.platform, lookup.arch));
  if (!packageJson) return undefined;
  const pathApi = lookup.platform === 'win32' ? path.win32 : path.posix;
  const binary = pathApi.join(pathApi.dirname(packageJson), lookup.platform === 'win32' ? `${tool}.exe` : tool);
  return lookup.fileExists(binary) ? binary : undefined;
}

// Platform packages are optionalDependencies of the meta package, so resolve from there (handles non-hoisted installs).
function resolveFromMeta(metaPackage: string, packageName: string): string | undefined {
  for (const base of [() => require.resolve(`${metaPackage}/package.json`), () => import.meta.url]) {
    try {
      return createRequire(base()).resolve(`${packageName}/package.json`);
    } catch {
      // try the next resolution base
    }
  }
  return undefined;
}

function defaultBundledPath(tool: ToolName): string | undefined {
  return findBundledBinary(tool, {
    platform: process.platform,
    arch: process.arch,
    resolvePackageJson: (packageName) => resolveFromMeta(BUNDLED_PACKAGES[tool], packageName),
    fileExists: isFile,
  });
}

export interface ExecutableFs {
  platform: NodeJS.Platform;
  isExecutable: (filePath: string) => boolean;
  chmod: (filePath: string, mode: number) => void;
  stat: (filePath: string) => { mode: number; size: number };
  copy: (from: string, to: string) => void;
  mkdir: (dir: string) => void;
  cacheDir: string;
}

function defaultCacheDir(env: Record<string, string | undefined> = process.env): string {
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'bayaan', 'bin');
}

const defaultExecutableFs: ExecutableFs = {
  platform: process.platform,
  isExecutable: (filePath) => {
    try {
      accessSync(filePath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  chmod: chmodSync,
  stat: (filePath) => statSync(filePath),
  copy: copyFileSync,
  mkdir: (dir) => mkdirSync(dir, { recursive: true }),
  cacheDir: defaultCacheDir(),
};

function sameSize(fs: ExecutableFs, a: string, b: string): boolean {
  try {
    return fs.stat(a).size === fs.stat(b).size;
  } catch {
    return false;
  }
}

/**
 * Bundled binaries arrive via npm tarballs; some (the @ffprobe-installer ones) are packed without the exec bit,
 * which their blocked postinstall would have added. Add it in place, or, when the install dir is read-only
 * (e.g. a root-owned global install), copy the binary into a per-user cache and make that copy executable.
 */
export function ensureExecutable(filePath: string, fs: ExecutableFs = defaultExecutableFs): string | undefined {
  if (fs.platform === 'win32' || fs.isExecutable(filePath)) return filePath;
  try {
    fs.chmod(filePath, fs.stat(filePath).mode | 0o111);
    if (fs.isExecutable(filePath)) return filePath;
  } catch {
    // fall through to the cache copy
  }
  try {
    const packageDir = path.posix.basename(path.posix.dirname(filePath));
    const scopeDir = path.posix.basename(path.posix.dirname(path.posix.dirname(filePath)));
    const cached = path.posix.join(fs.cacheDir, scopeDir, packageDir, path.posix.basename(filePath));
    if (!fs.isExecutable(cached) || !sameSize(fs, cached, filePath)) {
      fs.mkdir(path.posix.dirname(cached));
      fs.copy(filePath, cached);
      fs.chmod(cached, 0o755);
    }
    return fs.isExecutable(cached) ? cached : undefined;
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
    makeExecutable: (filePath) => ensureExecutable(filePath),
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

function installHint(tool: ToolName): string {
  const platformPackage = bundledPlatformPackage(tool, process.platform, process.arch);
  return (
    `Reinstall bayaan with optional dependencies enabled (do not use --omit=optional / --no-optional) so npm ` +
    `installs ${platformPackage}, install ffmpeg and ffprobe on your PATH, or set ${ENV_VARS.ffmpeg} / ${ENV_VARS.ffprobe}.`
  );
}

/**
 * Resolves a usable ffmpeg or ffprobe binary.
 * Order: BAYAAN_FFMPEG / BAYAAN_FFPROBE env var (must exist) → capable system binary on PATH → bundled binary from the per-platform
 * @ffmpeg-installer / @ffprobe-installer optional dependency.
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

  const installed = deps.bundledPath(tool);
  if (!installed || !deps.fileExists(installed)) {
    throw new MissingDependencyError(`No usable ${tool} found. ${installHint(tool)}`);
  }
  const bundled = deps.makeExecutable(installed);
  const version = bundled ? await probeVersion(bundled, deps.exec) : undefined;
  if (!bundled || !version) {
    throw new MissingDependencyError(`Bundled ${tool} at "${installed}" could not be executed. ${installHint(tool)}`);
  }
  return { path: bundled, source: 'bundled', version };
}

export const resolveFfmpeg = (overrides?: Partial<ResolveDeps>) => resolveBinary('ffmpeg', overrides);
export const resolveFfprobe = (overrides?: Partial<ResolveDeps>) => resolveBinary('ffprobe', overrides);

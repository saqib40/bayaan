import { accessSync, constants, existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';

export const BROWSER_ENV_VAR = 'BAYAAN_BROWSER_EXECUTABLE';
export const PUPPETEER_BROWSER_ENV_VAR = 'PUPPETEER_EXECUTABLE_PATH';

export const browserReportSchema = z.object({
  found: z.boolean(),
  executablePath: z.string().nullable(),
  source: z.enum(['env', 'system']).nullable(),
  envVar: z.string().nullable().optional(),
  error: z.string().optional(),
  missingLibs: z.array(z.string()),
});

export type BrowserReport = z.infer<typeof browserReportSchema>;

export interface BrowserDetectDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  exec: ExecFn;
  cwd?: string;
  isExecutable?: (filePath: string) => boolean;
}

export interface ResolveBrowserExecutableOptions {
  flag?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
  platform?: NodeJS.Platform;
}

function expandHome(
  filePath: string,
  env: Record<string, string | undefined>,
  pathApi: typeof path.posix | typeof path.win32 = path,
): string {
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    const home = env.HOME || env.USERPROFILE || os.homedir();
    return pathApi.join(home, filePath.slice(2));
  }
  return filePath;
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
    if (platform !== 'win32') accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readPathEnv(env: Record<string, string | undefined>, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    return (key ? env[key] : '') ?? '';
  }
  return env.PATH ?? '';
}

function findBinaryOnPath(
  names: readonly string[],
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  checkExecutable: (filePath: string) => boolean,
): string | null {
  const pathEnv = readPathEnv(env, platform);
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const exts = platform === 'win32' ? ['.exe', ''] : [''];
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      for (const ext of exts) {
        const candidate = pathApi.join(dir, name.toLowerCase().endsWith(ext) ? name : `${name}${ext}`);
        if (checkExecutable(candidate)) return candidate;
      }
    }
  }
  return null;
}

function systemBrowserCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>): {
  pathNames: readonly string[];
  fixedPaths: readonly string[];
} {
  if (platform === 'darwin') {
    const home = env.HOME || os.homedir();
    return {
      pathNames: ['chrome-headless-shell', 'chromium', 'google-chrome'],
      fixedPaths: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ...(home ? [path.posix.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')] : []),
      ],
    };
  }
  if (platform === 'win32') {
    const pf = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA;
    return {
      pathNames: ['chrome-headless-shell', 'chrome', 'chromium', 'msedge'],
      fixedPaths: [
        path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(localAppData
          ? [path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
          : []),
        path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    };
  }
  return {
    pathNames: ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'],
    fixedPaths: [],
  };
}

/**
 * Parses `ldd <binary>` output and returns deduplicated names of missing shared libraries
 * (lines matching `<lib> => not found`).
 */
export function parseLddMissingLibs(output: string): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+=>\s+not found\b/i.exec(line);
    const lib = match?.[1];
    if (lib && !seen.has(lib)) {
      seen.add(lib);
      missing.push(lib);
    }
  }
  return missing;
}

/**
 * Resolves and validates `--browser-executable` (flag) or `BAYAAN_BROWSER_EXECUTABLE` (env) for Remotion commands.
 * Precedence: `--browser-executable` > `BAYAAN_BROWSER_EXECUTABLE` > undefined.
 */
export function resolveBrowserExecutable(options: ResolveBrowserExecutableOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;

  let raw: string | undefined;
  let label: string;
  if (options.flag !== undefined) {
    label = '--browser-executable';
    raw = options.flag.trim();
    if (!raw) {
      throw new BayaanError('--browser-executable must be a non-empty path to an executable file.');
    }
  } else {
    label = BROWSER_ENV_VAR;
    const fromEnv = env[BROWSER_ENV_VAR]?.trim();
    if (!fromEnv) return undefined;
    raw = fromEnv;
  }

  if (raw.startsWith('-')) {
    throw new BayaanError(`${label} must be a file path, not a flag: ${raw}`);
  }

  const expanded = expandHome(raw, env);
  let resolved = path.resolve(cwd, expanded);

  let info: ReturnType<typeof statSync> | null = null;
  try {
    info = statSync(resolved);
  } catch {
    if (platform === 'win32' && !resolved.toLowerCase().endsWith('.exe')) {
      const exeCandidate = `${resolved}.exe`;
      try {
        info = statSync(exeCandidate);
        resolved = exeCandidate;
      } catch {
        info = null;
      }
    }
  }
  if (!info) {
    throw new BayaanError(`${label} not found: ${raw}`);
  }
  if (!info.isFile()) {
    throw new BayaanError(`${label} must be an executable file, not a directory: ${raw}`);
  }
  if (platform !== 'win32') {
    try {
      accessSync(resolved, constants.X_OK);
    } catch {
      throw new BayaanError(`${label} is not executable: ${raw}`);
    }
  }
  return resolved;
}

async function checkLinuxSharedLibs(
  executablePath: string,
  deps: BrowserDetectDeps,
  checkExecutable: (filePath: string) => boolean,
): Promise<string[]> {
  if (deps.platform !== 'linux') return [];
  const lddEnv: Record<string, string | undefined> = {
    LC_ALL: 'C',
    LD_LIBRARY_PATH: deps.env.LD_LIBRARY_PATH,
  };
  try {
    let res = await deps.exec('ldd', [executablePath], { timeout: 5000, env: lddEnv });
    if (res.exitCode === -1 && /ENOENT/i.test(res.stderr) && checkExecutable('/usr/bin/ldd')) {
      res = await deps.exec('/usr/bin/ldd', [executablePath], { timeout: 5000, env: lddEnv });
    }
    return parseLddMissingLibs(`${res.stdout}\n${res.stderr}`);
  } catch {
    return [];
  }
}

/**
 * Detects an optional local Chromium / Chrome headless browser executable and (on Linux)
 * verifies its dynamic shared library dependencies via `ldd`. Never fails `bayaan doctor`.
 */
export async function detectBrowser(overrides: Partial<BrowserDetectDeps> = {}): Promise<BrowserReport> {
  const deps: BrowserDetectDeps = {
    env: overrides.env ?? process.env,
    platform: overrides.platform ?? process.platform,
    exec: overrides.exec ?? createExec(),
    cwd: overrides.cwd ?? process.cwd(),
    ...(overrides.isExecutable ? { isExecutable: overrides.isExecutable } : {}),
  };

  const pathApi = deps.platform === 'win32' ? path.win32 : path.posix;
  const checkExecutable = deps.isExecutable ?? ((p: string) => isExecutableFile(p, deps.platform));

  // Explicit env vars take precedence and never silently fall back to system PATH.
  for (const envVar of [BROWSER_ENV_VAR, PUPPETEER_BROWSER_ENV_VAR] as const) {
    const raw = deps.env[envVar]?.trim();
    if (!raw) continue;
    if (raw.startsWith('-')) {
      return browserReportSchema.parse({
        found: false,
        executablePath: raw,
        source: 'env',
        envVar,
        error: `${envVar} must be a file path, not a flag: ${raw}`,
        missingLibs: [],
      });
    }
    const expanded = expandHome(raw, deps.env, pathApi);
    const resolved = pathApi.isAbsolute(expanded)
      ? expanded
      : pathApi.resolve(deps.cwd ?? process.cwd(), expanded);
    let validPath: string | null = null;
    if (checkExecutable(resolved)) {
      validPath = resolved;
    } else if (
      deps.platform === 'win32' &&
      !resolved.toLowerCase().endsWith('.exe') &&
      checkExecutable(`${resolved}.exe`)
    ) {
      validPath = `${resolved}.exe`;
    }
    if (!validPath) {
      return browserReportSchema.parse({
        found: false,
        executablePath: resolved,
        source: 'env',
        envVar,
        error: `${envVar} does not point to an executable file: ${raw}`,
        missingLibs: [],
      });
    }
    const missingLibs = await checkLinuxSharedLibs(validPath, deps, checkExecutable);
    return browserReportSchema.parse({
      found: true,
      executablePath: validPath,
      source: 'env',
      envVar,
      missingLibs,
    });
  }

  // Fallback: detect system browser on PATH or standard OS install paths.
  const candidates = systemBrowserCandidates(deps.platform, deps.env);
  let systemPath = findBinaryOnPath(candidates.pathNames, deps.env, deps.platform, checkExecutable);
  if (!systemPath) {
    for (const fixed of candidates.fixedPaths) {
      if (checkExecutable(fixed)) {
        systemPath = fixed;
        break;
      }
    }
  }
  if (!systemPath) {
    return browserReportSchema.parse({
      found: false,
      executablePath: null,
      source: null,
      envVar: null,
      missingLibs: [],
    });
  }

  const missingLibs = await checkLinuxSharedLibs(systemPath, deps, checkExecutable);
  return browserReportSchema.parse({
    found: true,
    executablePath: systemPath,
    source: 'system',
    envVar: null,
    missingLibs,
  });
}

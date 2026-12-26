import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { createExec, type ExecFn } from '../ffmpeg/run.js';

export const engineStatusSchema = z.object({
  found: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
});

export const enginesReportSchema = z.object({
  melt: engineStatusSchema,
  kdenlive: engineStatusSchema,
  blender: engineStatusSchema.optional(),
});

export type EngineStatus = z.infer<typeof engineStatusSchema>;
export type EnginesReport = z.infer<typeof enginesReportSchema>;

export interface EngineDetectDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  exec: ExecFn;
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
): string | null {
  const pathEnv = readPathEnv(env, platform);
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  // Avoid .cmd/.bat shims on win32 because spawn runs with shell: false.
  const exts = platform === 'win32' ? ['.exe', ''] : [''];
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      for (const ext of exts) {
        const candidate = pathApi.join(dir, name.toLowerCase().endsWith(ext) ? name : `${name}${ext}`);
        if (isExecutableFile(candidate, platform)) return candidate;
      }
    }
  }
  return null;
}

function parseVersionLine(text: string, prefixPattern?: RegExp): string | null {
  if (prefixPattern) {
    const specific = prefixPattern.exec(text);
    if (specific?.[1]) return specific[1];
  }
  const match = /(\d+\.\d+(?:\.\d+)?)/.exec(text);
  return match?.[1] ?? null;
}

async function probeEngine(
  binaryNames: readonly string[],
  envOverrideKey: string | undefined,
  versionArgs: readonly string[],
  deps: EngineDetectDeps,
  options: { timeoutMs?: number; versionPattern?: RegExp; signaturePattern?: RegExp } = {},
): Promise<EngineStatus> {
  const override = envOverrideKey ? deps.env[envOverrideKey]?.trim() : undefined;
  let binPath: string | null;
  if (override) {
    // Explicit env override must never silently fall back to a different binary on PATH.
    if (isExecutableFile(override, deps.platform)) {
      binPath = override;
    } else if (deps.platform === 'win32' && !override.toLowerCase().endsWith('.exe') && isExecutableFile(`${override}.exe`, deps.platform)) {
      binPath = `${override}.exe`;
    } else {
      return { found: false, path: null, version: null };
    }
  } else {
    binPath = findBinaryOnPath(binaryNames, deps.env, deps.platform);
  }
  if (!binPath) return { found: false, path: null, version: null };
  try {
    const res = await deps.exec(binPath, [...versionArgs], {
      timeout: options.timeoutMs ?? 4000,
      env: { ...deps.env, QT_QPA_PLATFORM: deps.env.QT_QPA_PLATFORM ?? 'offscreen' },
    });
    if (res.exitCode !== 0) return { found: false, path: null, version: null };
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    if (options.signaturePattern && !options.signaturePattern.test(combined)) {
      return { found: false, path: null, version: null };
    }
    return {
      found: true,
      path: binPath,
      version: parseVersionLine(combined, options.versionPattern),
    };
  } catch {
    return { found: false, path: null, version: null };
  }
}

/** Resolves optional Tier 1 MLT (`melt`) executable from `BAYAAN_MELT` or `PATH`. */
export async function detectMelt(overrides: Partial<EngineDetectDeps> = {}): Promise<EngineStatus> {
  const deps: EngineDetectDeps = {
    env: overrides.env ?? process.env,
    platform: overrides.platform ?? process.platform,
    exec: overrides.exec ?? createExec(),
  };
  return probeEngine(['melt-7', 'melt'], 'BAYAAN_MELT', ['-version'], deps, {
    // Reject non-MLT binaries named `melt` (e.g. WiX Toolset's `melt.exe` MSI decompiler on Windows CI).
    signaturePattern: /\b(?:melt(?:-\d+)?\s+\d|mltframework|meltytech)\b/i,
    versionPattern: /melt(?:-\d+)?\s+(\d+\.\d+(?:\.\d+)?)/i,
  });
}

/** Resolves optional Tier 1 Kdenlive executable from `PATH`. */
export async function detectKdenlive(overrides: Partial<EngineDetectDeps> = {}): Promise<EngineStatus> {
  const deps: EngineDetectDeps = {
    env: overrides.env ?? process.env,
    platform: overrides.platform ?? process.platform,
    exec: overrides.exec ?? createExec(),
  };
  return probeEngine(['kdenlive'], undefined, ['--version'], deps);
}

function standardBlenderCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] {
  if (platform === 'darwin') {
    const home = env.HOME || os.homedir();
    return [
      '/Applications/Blender.app/Contents/MacOS/Blender',
      ...(home ? [path.posix.join(home, 'Applications/Blender.app/Contents/MacOS/Blender')] : []),
    ];
  }
  if (platform === 'win32') {
    const pf = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const base = path.win32.join(pf, 'Blender Foundation');
    try {
      const entries = readdirSync(base)
        .filter((d) => /^Blender\s+\d/i.test(d))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      return entries.map((d) => path.win32.join(base, d, 'blender.exe'));
    } catch {
      return [];
    }
  }
  return [];
}

/** Resolves optional Tier 3 Blender 4.x/5.x executable from `BAYAAN_BLENDER`, `PATH`, or standard OS install paths. */
export async function detectBlender(overrides: Partial<EngineDetectDeps> = {}): Promise<EngineStatus> {
  const deps: EngineDetectDeps = {
    env: overrides.env ?? process.env,
    platform: overrides.platform ?? process.platform,
    exec: overrides.exec ?? createExec(),
  };
  const probeOpts = { timeoutMs: 10_000, versionPattern: /Blender\s+(\d+\.\d+(?:\.\d+)?)/i };
  const override = deps.env.BAYAAN_BLENDER?.trim();
  if (override) {
    return probeEngine(['blender'], 'BAYAAN_BLENDER', ['--version'], deps, probeOpts);
  }
  const onPath = await probeEngine(['blender'], undefined, ['--version'], deps, probeOpts);
  if (onPath.found) return onPath;

  for (const candidate of standardBlenderCandidates(deps.platform, deps.env)) {
    if (isExecutableFile(candidate, deps.platform)) {
      const found = await probeEngine([], 'BAYAAN_BLENDER', ['--version'], {
        ...deps,
        env: { ...deps.env, BAYAAN_BLENDER: candidate },
      }, probeOpts);
      if (found.found) return found;
    }
  }
  return { found: false, path: null, version: null };
}

/** Probes optional Tier 1/3 external NLE & VFX engines without ever failing `bayaan doctor`. */
export async function detectEngines(overrides: Partial<EngineDetectDeps> = {}): Promise<EnginesReport> {
  const [melt, kdenlive, blender] = await Promise.all([
    detectMelt(overrides),
    detectKdenlive(overrides),
    detectBlender(overrides),
  ]);
  return enginesReportSchema.parse({ melt, kdenlive, blender });
}

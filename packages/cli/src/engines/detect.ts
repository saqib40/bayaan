import { accessSync, constants, existsSync, statSync } from 'node:fs';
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

function findBinaryOnPath(
  names: readonly string[],
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): string | null {
  const pathEnv = env.PATH ?? env.Path ?? '';
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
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

function parseVersionLine(text: string): string | null {
  const match = /(\d+\.\d+(?:\.\d+)?)/.exec(text);
  return match?.[1] ?? null;
}

async function probeEngine(
  binaryNames: readonly string[],
  envOverrideKey: string | undefined,
  versionArgs: readonly string[],
  deps: EngineDetectDeps,
): Promise<EngineStatus> {
  const override = envOverrideKey ? deps.env[envOverrideKey]?.trim() : undefined;
  let binPath: string | null;
  if (override) {
    // Explicit env override must never silently fall back to a different binary on PATH.
    if (!isExecutableFile(override, deps.platform)) {
      return { found: false, path: null, version: null };
    }
    binPath = override;
  } else {
    binPath = findBinaryOnPath(binaryNames, deps.env, deps.platform);
  }
  if (!binPath) return { found: false, path: null, version: null };
  try {
    const res = await deps.exec(binPath, [...versionArgs], {
      timeout: 4000,
      env: { QT_QPA_PLATFORM: deps.env.QT_QPA_PLATFORM ?? 'offscreen' },
    });
    if (res.exitCode !== 0) return { found: false, path: null, version: null };
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    return {
      found: true,
      path: binPath,
      version: parseVersionLine(combined),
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
  return probeEngine(['melt-7', 'melt'], 'BAYAAN_MELT', ['-version'], deps);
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

/** Probes optional Tier 1 external NLE/render engines without ever failing `bayaan doctor`. */
export async function detectEngines(overrides: Partial<EngineDetectDeps> = {}): Promise<EnginesReport> {
  const [melt, kdenlive] = await Promise.all([detectMelt(overrides), detectKdenlive(overrides)]);
  return enginesReportSchema.parse({ melt, kdenlive });
}

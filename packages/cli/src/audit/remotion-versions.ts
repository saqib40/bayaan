import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const versionMismatchSchema = z.object({
  pkg: z.string(),
  version: z.string(),
  expected: z.string(),
  location: z.enum(['package.json', 'node_modules']),
});

export const remotionVersionCheckSchema = z.object({
  baseVersion: z.string().nullable(),
  mismatches: z.array(versionMismatchSchema),
});

export type VersionMismatch = z.infer<typeof versionMismatchSchema>;
export type RemotionVersionCheck = z.infer<typeof remotionVersionCheckSchema>;

function normalizeSpec(spec: string): string {
  return spec.trim().replace(/^[~^=]+/, '');
}

function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Checks whether all `@remotion/*` dependencies in `package.json` and installed `node_modules/@remotion/*`
 * match the base `remotion` package version.
 */
export function checkRemotionVersions(projectDir: string): RemotionVersionCheck {
  const pkgJsonPath = path.join(projectDir, 'package.json');
  const pkg = existsSync(pkgJsonPath) ? readJsonObject(pkgJsonPath) : null;
  const deps: Record<string, string> = {
    ...((pkg?.dependencies as Record<string, string> | undefined) ?? {}),
    ...((pkg?.devDependencies as Record<string, string> | undefined) ?? {}),
  };

  const remotionNodePkg = readJsonObject(path.join(projectDir, 'node_modules', 'remotion', 'package.json'));
  const installedBase = typeof remotionNodePkg?.version === 'string' ? remotionNodePkg.version : null;
  const declaredBase = typeof deps.remotion === 'string' ? normalizeSpec(deps.remotion) : null;
  const baseVersion = installedBase ?? declaredBase;
  if (!baseVersion) return { baseVersion: null, mismatches: [] };

  const mismatches: VersionMismatch[] = [];
  const seenInstalled = new Set<string>();

  const scopeDir = path.join(projectDir, 'node_modules', '@remotion');
  if (existsSync(scopeDir)) {
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgName = `@remotion/${entry.name}`;
      const info = readJsonObject(path.join(scopeDir, entry.name, 'package.json'));
      const version = typeof info?.version === 'string' ? info.version : null;
      if (!version) continue;
      seenInstalled.add(pkgName);
      if (version !== baseVersion) {
        mismatches.push({ pkg: pkgName, version, expected: baseVersion, location: 'node_modules' });
      }
    }
  }

  for (const [name, rawSpec] of Object.entries(deps)) {
    if (!name.startsWith('@remotion/') || seenInstalled.has(name)) continue;
    const spec = normalizeSpec(rawSpec);
    if (!/^\d+\.\d+\.\d+/.test(spec)) continue;
    if (spec !== baseVersion) {
      mismatches.push({ pkg: name, version: spec, expected: baseVersion, location: 'package.json' });
    }
  }

  mismatches.sort((a, b) => a.pkg.localeCompare(b.pkg));
  return { baseVersion, mismatches };
}

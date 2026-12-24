import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli.js';
import {
  ROUTING_INTENTS,
  createOutput,
  parseRoutingIntent,
  planCapabilityRoute,
  routeCapabilities,
  routeResultSchema,
  runRoute,
  snapshotFromDoctor,
  type CapabilitySnapshot,
} from '../src/index.js';

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');
const temps: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'bayaan-p5-'));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  while (temps.length > 0) {
    await rm(temps.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

const MINIMAL_TIER0: CapabilitySnapshot = {
  ffmpegOk: true,
  ffprobeOk: true,
  remotionFound: false,
  optionalFilters: {
    lut3d: true,
    vignette: true,
    noise: true,
    eq: true,
    colorkey: true,
    lumakey: true,
    alphamerge: true,
    alphaextract: true,
    scale2ref: true,
  },
  sttReady: false,
  meltFound: false,
  kdenliveFound: false,
  blenderFound: false,
  blenderVersion: null,
  matteCustomReady: false,
  matteRvmReady: false,
};

const FULL_STACK: CapabilitySnapshot = {
  ffmpegOk: true,
  ffprobeOk: true,
  remotionFound: true,
  optionalFilters: {
    lut3d: true,
    vignette: true,
    noise: true,
    eq: true,
    xfade: true,
    colorkey: true,
    lumakey: true,
    alphamerge: true,
    alphaextract: true,
    scale2ref: true,
  },
  sttReady: true,
  meltFound: true,
  kdenliveFound: true,
  blenderFound: true,
  blenderVersion: '5.0.1',
  matteCustomReady: false,
  matteRvmReady: true,
};

const CUSTOM_MATTE_OLD_BLENDER: CapabilitySnapshot = {
  ...FULL_STACK,
  blenderVersion: '4.1.0',
  matteCustomReady: true,
};

const LUMA_ONLY: CapabilitySnapshot = {
  ...MINIMAL_TIER0,
  optionalFilters: {
    ...MINIMAL_TIER0.optionalFilters,
    colorkey: false,
  },
};

const NO_FFMPEG: CapabilitySnapshot = {
  ...MINIMAL_TIER0,
  ffmpegOk: false,
  ffprobeOk: false,
  optionalFilters: {},
};

function assertValidBayaanCommand(cmdLine: string): void {
  const tokens = cmdLine.trim().split(/\s+/);
  expect(tokens[0]).toBe('bayaan');
  const cli = createProgram();
  function stub(cmd: Command) {
    cmd.exitOverride().action(() => undefined);
    cmd.commands.forEach(stub);
  }
  stub(cli);
  expect(() => cli.parse(tokens.slice(1), { from: 'user' }), `Invalid recommended CLI command: ${cmdLine}`).not.toThrow();
}

describe('Phase 5: Capability-based routing matrix & fallback rules', () => {
  it('parses routing intents and rejects unknown values clearly', () => {
    expect(parseRoutingIntent(undefined)).toBe('all');
    expect(parseRoutingIntent('')).toBe('all');
    expect(parseRoutingIntent('ALL')).toBe('all');
    for (const intent of ROUTING_INTENTS) {
      expect(parseRoutingIntent(intent)).toBe(intent);
    }
    expect(() => parseRoutingIntent('unknown-intent')).toThrow(/Unknown routing intent/i);
  });

  it('routes every intent with clean fallbacks when only Tier 0 (FFmpeg) is installed', () => {
    const plan = planCapabilityRoute(MINIMAL_TIER0, 'all');
    expect(plan.recommendations.map((r) => r.intent)).toEqual([...ROUTING_INTENTS]);

    const byIntent = new Map(plan.recommendations.map((r) => [r.intent, r]));
    expect(byIntent.get('motion-graphics')).toMatchObject({ tier: 'tier0', fallbackUsed: false, primarySkill: 'bayaan-workflow' });
    expect(byIntent.get('footage-edit')).toMatchObject({ tier: 'tier1', engine: 'ffmpeg', fallbackUsed: true });
    expect(byIntent.get('text-behind-subject')).toMatchObject({ tier: 'tier2', engine: 'cutout:chroma', fallbackUsed: true });
    expect(byIntent.get('hero-3d')).toMatchObject({ tier: 'tier0', engine: 'remotion+css3d', fallbackUsed: true });
    expect(byIntent.get('filmic-finish')).toMatchObject({ tier: 'tier0', engine: 'ffmpeg:grade', fallbackUsed: true });
    expect(byIntent.get('nle-handoff')).toMatchObject({ tier: 'tier1', engine: 'otio+mlt', fallbackUsed: false });

    expect(byIntent.get('hero-3d')?.upgradeHint).toMatch(/Blender 4\.2\+/);
    expect(byIntent.get('text-behind-subject')?.upgradeHint).toMatch(/BAYAAN_RVM_MODEL/);
    // Chroma fallback must include --key-color so the recommended command executes without error.
    expect(byIntent.get('text-behind-subject')?.commands[0]).toContain('--backend chroma');
    expect(byIntent.get('text-behind-subject')?.commands[0]).toContain('--key-color');
  });

  it('falls back to luma when colorkey is absent and reports incomplete prerequisites when ffmpeg is missing', () => {
    const luma = planCapabilityRoute(LUMA_ONLY, 'text-behind-subject');
    expect(luma.availableTiers.tier2.bestBackend).toBe('luma');
    expect(luma.recommendations[0]?.engine).toBe('cutout:luma');
    expect(luma.recommendations[0]?.commands[0]).toContain('--backend luma');

    const broken = planCapabilityRoute(NO_FFMPEG, 'all');
    expect(broken.availableTiers.tier0.ready).toBe(false);
    expect(broken.availableTiers.tier1.ffmpegComposite).toBe(false);
    expect(broken.availableTiers.tier2.bestBackend).toBe('none');
    expect(broken.recommendations.every((r) => r.notes[0]?.includes('bayaan doctor'))).toBe(true);
    const matting = broken.recommendations.find((r) => r.intent === 'text-behind-subject');
    expect(matting?.engine).toBe('unavailable');
    expect(matting?.commands).toEqual(['bayaan doctor --json']);

    // Unparseable/null Blender version is not treated as recommended 4.2+.
    const unknownBlender = planCapabilityRoute({ ...FULL_STACK, blenderVersion: null }, 'hero-3d');
    expect(unknownBlender.availableTiers.tier3.recommendedVersion).toBe(false);
  });

  it('upgrades intents automatically to Tier 1 melt/kdenlive, Tier 2 RVM/custom matte, and Tier 3 Blender 5.0', () => {
    const full = planCapabilityRoute(FULL_STACK, 'all');
    const byFull = new Map(full.recommendations.map((r) => [r.intent, r]));
    expect(byFull.get('footage-edit')).toMatchObject({ tier: 'tier1', engine: 'melt', fallbackUsed: false, upgradeHint: null });
    expect(byFull.get('text-behind-subject')).toMatchObject({ tier: 'tier2', engine: 'cutout:rvm', fallbackUsed: false, upgradeHint: null });
    expect(byFull.get('hero-3d')).toMatchObject({ tier: 'tier3', engine: 'blender', fallbackUsed: false, upgradeHint: null });
    expect(byFull.get('filmic-finish')).toMatchObject({ tier: 'tier3', engine: 'blender:filmic-grade', fallbackUsed: false, upgradeHint: null });
    expect(byFull.get('nle-handoff')).toMatchObject({ tier: 'tier1', engine: 'otio+kdenlive', upgradeHint: null });

    // Custom matte takes precedence over RVM, and Blender 3.6 warns to upgrade to 4.2+/5.x.
    const custom = planCapabilityRoute(CUSTOM_MATTE_OLD_BLENDER, 'all');
    const byCustom = new Map(custom.recommendations.map((r) => [r.intent, r]));
    expect(byCustom.get('text-behind-subject')?.engine).toBe('cutout:custom');
    expect(custom.availableTiers.tier3.recommendedVersion).toBe(false);
    expect(byCustom.get('hero-3d')?.upgradeHint).toMatch(/Upgrade Blender/);
  });

  it('emits only syntactically valid Bayaan CLI commands across all profiles and intents', () => {
    for (const profile of [MINIMAL_TIER0, FULL_STACK, CUSTOM_MATTE_OLD_BLENDER, LUMA_ONLY, NO_FFMPEG]) {
      const plan = planCapabilityRoute(profile, 'all');
      for (const rec of plan.recommendations) {
        expect(rec.commands.length).toBeGreaterThan(0);
        for (const cmd of rec.commands) {
          assertValidBayaanCommand(cmd);
        }
      }
    }
  });

  it('extracts snapshots cleanly from DoctorReport and executes in-process & via built CLI (exit 0 / 1)', async () => {
    const dir = await makeTempDir();

    // Missing project directory or file path rejected cleanly.
    await expect(routeCapabilities('all', { project: path.join(dir, 'nope') })).rejects.toThrow(/Project directory not found/);
    const regularFile = path.join(dir, 'not-a-dir.txt');
    await writeFile(regularFile, 'hi');
    await expect(routeCapabilities('all', { project: regularFile })).rejects.toThrow(/Project directory not found/);

    // In-process live probe.
    const live = await routeCapabilities('hero-3d', { project: dir }, { engineDetect: { env: { PATH: '' }, platform: 'linux' } });
    expect(routeResultSchema.parse(live).recommendations).toHaveLength(1);
    expect(live.recommendations[0]?.intent).toBe('hero-3d');

    const lines: string[] = [];
    const out = createOutput({ json: false });
    out.info = (msg: string) => lines.push(msg);
    const code = await runRoute('all', { project: dir }, out, { engineDetect: { env: { PATH: '' }, platform: 'linux' } });
    expect(code).toBe(0);
    expect(lines.some((l) => l.includes('Capabilities:'))).toBe(true);

    // Snapshot helper unit check with custom matte error ignored.
    const snap = snapshotFromDoctor({
      ok: true,
      node: { version: '22.0.0', ok: true, required: '>=20' },
      ffmpeg: { ok: true, path: '/bin/ffmpeg', source: 'system', version: '7.0' },
      ffprobe: { ok: true, path: '/bin/ffprobe', source: 'system', version: '7.0' },
      filters: { required: { select: true, tile: true, scale: true }, optional: { colorkey: true, alphamerge: true } },
      remotion: { found: true, version: '4.0.0' },
      engines: {
        melt: { found: false, path: null, version: null },
        kdenlive: { found: false, path: null, version: null },
        blender: { found: true, path: '/bin/blender', version: '5.0.1' },
      },
      matting: {
        customCmdSet: true,
        customCmdError: 'missing {output}',
        rvmModelPath: null,
        rvmModelFound: false,
        pythonPath: null,
        onnxRuntimeReady: false,
      },
    });
    expect(snap.matteCustomReady).toBe(false);
    expect(snap.blenderFound).toBe(true);

    // Built CLI subprocess checks: all intents (0), single intent (0), invalid intent (1).
    const allRun = await execa(process.execPath, [cliPath, 'route', '--project', dir, '--json'], { reject: false });
    expect(allRun.exitCode, allRun.stderr).toBe(0);
    const parsedAll = routeResultSchema.parse(JSON.parse(allRun.stdout));
    expect(parsedAll.recommendations).toHaveLength(ROUTING_INTENTS.length);

    const oneRun = await execa(process.execPath, [cliPath, 'route', 'nle-handoff', '--project', dir, '--json'], { reject: false });
    expect(oneRun.exitCode, oneRun.stderr).toBe(0);
    expect(JSON.parse(oneRun.stdout).recommendations[0].intent).toBe('nle-handoff');

    const badRun = await execa(process.execPath, [cliPath, 'route', 'not-real', '--json'], { reject: false });
    expect(badRun.exitCode).toBe(1);
  });
});

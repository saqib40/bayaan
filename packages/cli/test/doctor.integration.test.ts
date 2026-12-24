import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { beforeAll, describe, expect, it } from 'vitest';
import { doctorReportSchema } from '../src/index.js';
import { listFilters } from '../src/ffmpeg/resolve.js';

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');

// Empty PATH hides any system ffmpeg so the bundled @ffmpeg-installer/@ffprobe-installer binaries are exercised.
function runCli(args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env, PATH: '', Path: '', BAYAAN_FFMPEG: '', BAYAAN_FFPROBE: '' };
  return execa(process.execPath, [cliPath, ...args], { env: { ...base, ...env }, extendEnv: false, reject: false });
}

describe('bayaan doctor (built CLI)', () => {
  beforeAll(() => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
  });

  it('reports the bundled ffmpeg and ffprobe as usable and exits 0', async () => {
    const result = await runCli(['doctor', '--json']);

    expect(result.exitCode, result.stderr).toBe(0);
    const report = doctorReportSchema.parse(JSON.parse(result.stdout));
    expect(report.ok).toBe(true);
    expect(report.ffmpeg).toMatchObject({ ok: true, source: 'bundled' });
    expect(report.ffprobe).toMatchObject({ ok: true, source: 'bundled' });
    expect(report.ffmpeg.version).toMatch(/\d/);
    expect(Object.values(report.filters.required).every(Boolean)).toBe(true);
    expect(report.filters.optional).toHaveProperty('xfade');
    expect(report.filters.optional.colorkey).toBe(true);
    expect(report.filters.optional.lumakey).toBe(true);
    expect(report.filters.optional.alphamerge).toBe(true);
    expect(report.filters.optional.alphaextract).toBe(true);
    expect(report.filters.optional.despill).toBe(true);
    expect(report.filters.optional.scale2ref).toBe(true);
    expect(report.engines?.melt.found).toBe(false);
    expect(report.engines?.kdenlive.found).toBe(false);
    expect(report.engines?.blender).toBeDefined();
    expect(report.matting).toBeDefined();
    expect(result.stderr).toContain('warning: using bundled ffmpeg');
  });

  it('bundles an ffmpeg with the filters later commands rely on', async () => {
    const report = doctorReportSchema.parse(JSON.parse((await runCli(['doctor', '--json'])).stdout));

    const filters = await listFilters(report.ffmpeg.path ?? '');

    for (const name of [
      'showinfo', 'tblend', 'signalstats', 'astats', 'ametadata', 'palettegen', 'paletteuse', 'ssim',
      'overlay', 'colorchannelmixer', 'concat', 'pad', 'acrossfade', 'anullsrc', 'apad', 'atrim', 'aformat', 'settb',
      'colorkey', 'lumakey', 'alphamerge', 'alphaextract', 'despill', 'scale2ref', 'gblur', 'negate',
    ]) {
      expect(filters.has(name), name).toBe(true);
    }
  });

  it('exits 2 with a JSON error when BAYAAN_FFMPEG points to a missing file', async () => {
    const missing = path.join(path.dirname(cliPath), 'does-not-exist', 'ffmpeg');

    const result = await runCli(['--json', 'doctor'], { BAYAAN_FFMPEG: missing });

    expect(result.exitCode).toBe(2);
    const report = doctorReportSchema.parse(JSON.parse(result.stdout));
    expect(report.ok).toBe(false);
    expect(report.ffmpeg.error).toContain('BAYAAN_FFMPEG');
    expect(report.ffprobe.ok).toBe(true);
  });

  it('exits 1 on an unknown command', async () => {
    const result = await runCli(['no-such-command']);

    expect(result.exitCode).toBe(1);
  });
});

import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  collectDoctorReport,
  createOutput,
  exec,
  formatBadgeTimestamp,
  formatZoomBadgeTimestamp,
  inspectVideo,
  resolveFfmpeg,
  stampLabelBadges,
  tileBadgeOrigin,
  zoom,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = createOutput({ json: true });

let workDir: string;
let grayClip: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'labels-'));
  grayClip = path.join(workDir, 'gray.mp4');
  const ffmpeg = await resolveFfmpeg();
  const r = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x808080:s=320x240:r=25:d=2',
    '-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p',
    grayClip,
  ]);
  if (r.exitCode !== 0) throw new Error(`gray setup failed: ${r.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bitmap timestamp labels (#17)', () => {
  it('formats short, minute, and hour timestamps cleanly', () => {
    expect(formatBadgeTimestamp(1.53)).toBe('00:01.5');
    expect(formatBadgeTimestamp(75.2)).toBe('01:15.2');
    expect(formatBadgeTimestamp(3665)).toBe('01:01:05');
    expect(formatZoomBadgeTimestamp(1.533)).toBe('1.533s');
    expect(formatZoomBadgeTimestamp(75.25)).toBe('01:15.25');
  });

  it('computes tile origins and stamps dark pill + white glyph pixels without touching exterior', () => {
    expect(tileBadgeOrigin(648, 488, { cols: 2, rows: 2, padding: 4, margin: 4 }, 3, 4)).toEqual({
      x: 330,
      y: 250,
    });

    const w = 120;
    const h = 40;
    const rgb = new Uint8Array(w * h * 3).fill(128);
    stampLabelBadges(rgb, w, h, [{ x: 4, y: 4, text: '01:23.4' }], 1);

    let darkPixels = 0;
    let whitePixels = 0;
    for (let y = 4; y < 15; y += 1) {
      for (let x = 4; x < 48; x += 1) {
        const idx = (y * w + x) * 3;
        const r = rgb[idx] ?? 0;
        if (r < 60) darkPixels += 1;
        if (r === 255) whitePixels += 1;
      }
    }
    expect(darkPixels).toBeGreaterThan(50);
    expect(whitePixels).toBeGreaterThan(20);
    // Pixel well outside the badge remains untouched
    expect(rgb[(35 * w + 100) * 3]).toBe(128);
  });

  it('falls back to bitmap labels in zoom when drawtext is absent and always labels inspect sheets', async () => {
    const project = path.join(workDir, 'proj');
    mkdirSync(project, { recursive: true });
    // Filter `listFilters` output by wrapping exec so `-filters` omits `drawtext`.
    const wrappedExec: typeof exec = async (file, args, opts) => {
      const res = await exec(file, args, opts);
      if (args.includes('-filters')) {
        return { ...res, stdout: res.stdout.replace(/drawtext/g, 'no_dt') };
      }
      return res;
    };

    const zoomRes = await zoom(grayClip, { from: '0', to: '0.5', fps: '10' }, quiet, {
      cwd: project,
      exec: wrappedExec,
    });
    expect(zoomRes.labels).toBe(true);
    expect(zoomRes.labelMethod).toBe('bitmap');
    expect(existsSync(zoomRes.files.motionSheet)).toBe(true);

    const inspectRes = await inspectVideo(grayClip, { tiles: '4', columns: '2', audioQc: false }, { cwd: project });
    expect(existsSync(path.join(project, inspectRes.sheet))).toBe(true);
    const report = await collectDoctorReport();
    expect(Object.hasOwn(report.filters.optional, 'drawtext')).toBe(true);

    // Confirm stamped badge pixels exist in top-left of tile 0 on the solid gray inspect sheet.
    const ffmpeg = await resolveFfmpeg();
    const raw = path.join(workDir, 'sheet.rgb');
    const dec = await exec(ffmpeg.path, ['-y', '-i', path.join(project, inspectRes.sheet), '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
    expect(dec.exitCode).toBe(0);
    const { readFileSync } = await import('node:fs');
    const buf = readFileSync(raw);
    let hasDark = false;
    let hasBright = false;
    // Tile 0 starts at (4,4) with inset 4 -> badge starts at (8,8).
    const probe = await exec(ffmpeg.path, ['-hide_banner', '-i', path.join(project, inspectRes.sheet)]);
    const dim = /(\d+)x(\d+)/.exec(probe.stderr);
    const sw = Number(dim?.[1] ?? 0);
    for (let y = 8; y < 28; y += 1) {
      for (let x = 8; x < 90; x += 1) {
        const lum = buf[(y * sw + x) * 3] ?? 128;
        if (lum < 60) hasDark = true;
        if (lum > 220) hasBright = true;
      }
    }
    expect(hasDark).toBe(true);
    expect(hasBright).toBe(true);
  }, 30_000);
});

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeResultSchema,
  beatsFileSchema,
  exec,
  metaFileSchema,
  paletteFileSchema,
  parseFrameFileName,
  resolveFfmpeg,
  scenesFileSchema,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist', 'cli.js');

// Synthetic reference: red 0–1.2s, white 1.2–2.8s, black 2.8–4s (hard cuts at 1.2 and 2.8)
// with a 0.1s 880 Hz beep every 0.5s.
const CUTS = [1.2, 2.8];
const BEEPS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
const DURATION = 4;

let workDir: string;

async function makeVideo(file: string, withAudio: boolean): Promise<void> {
  const ffmpeg = await resolveFfmpeg();
  const color = (c: string, d: number) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x240:r=25:d=${d}`];
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...color('red', 1.2), ...color('white', 1.6), ...color('black', 1.2),
    ...(withAudio ? ['-f', 'lavfi', '-i', 'aevalsrc=0.8*sin(2*PI*880*t)*lt(mod(t\\,0.5)\\,0.1):s=44100:d=4'] : []),
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]',
    ...(withAudio ? ['-map', '3:a', '-c:a', 'aac'] : []),
    '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p',
    file,
  ];
  const result = await exec(ffmpeg.path, args);
  if (result.exitCode !== 0) throw new Error(`Could not generate test video: ${result.stderr}`);
}

function runCli(args: string[]) {
  return execa(process.execPath, [cliPath, ...args], { cwd: workDir, reject: false });
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(path.join(workDir, file), 'utf8'));
}

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

describe('bayaan analyze (built CLI)', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    const tmpRoot = path.join(packageDir, '.test-tmp');
    mkdirSync(tmpRoot, { recursive: true });
    workDir = mkdtempSync(path.join(tmpRoot, 'analyze-'));
    await Promise.all([
      makeVideo(path.join(workDir, 'Synthetic Spot.mp4'), true),
      makeVideo(path.join(workDir, 'silent.mp4'), false),
    ]);
  }, 60_000);

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('writes meta, timestamped frames, scenes, beats, palette and a contact sheet', async () => {
    const result = await runCli(['--json', 'analyze', 'Synthetic Spot.mp4']);

    expect(result.exitCode, result.stderr).toBe(0);
    const summary = analyzeResultSchema.parse(JSON.parse(result.stdout));
    expect(summary).toMatchObject({
      name: 'synthetic-spot',
      directory: '.bayaan/reference/synthetic-spot',
      meta: { fps: 25, width: 320, height: 240, audioStreams: 1 },
      counts: { scenes: 3, cuts: 2, beats: BEEPS.length },
    });
    expect(summary.meta.duration).toBeCloseTo(DURATION, 1);

    const meta = metaFileSchema.parse(readJson(summary.files.meta));
    expect(meta.audioStreams).toHaveLength(1);
    expect(meta.source).toBe('Synthetic Spot.mp4');
    expect(readFileSync(path.join(workDir, summary.directory, '.source'), 'utf8').trim()).toBe(path.join(workDir, 'Synthetic Spot.mp4'));

    const frameNames = readdirSync(path.join(workDir, summary.files.frames)).sort();
    expect(Math.abs(frameNames.length - DURATION * 4)).toBeLessThanOrEqual(1);
    expect(summary.counts.frames).toBe(frameNames.length);
    expect(frameNames[0]).toBe('t000000.000.jpg');
    expect(frameNames.map((name) => parseFrameFileName(name))).toEqual(frameNames.map((_, i) => i * 0.25));

    const scenes = scenesFileSchema.parse(readJson(summary.files.scenes));
    scenes.cuts.forEach((cut, i) => expect(Math.abs(cut.time - (CUTS[i] as number))).toBeLessThanOrEqual(0.05));
    expect(scenes.scenes.map((s) => [s.start, s.end])).toEqual([[0, scenes.cuts[0]?.time], [scenes.cuts[0]?.time, scenes.cuts[1]?.time], [scenes.cuts[1]?.time, scenes.duration]]);

    const beats = beatsFileSchema.parse(readJson(summary.files.beats));
    beats.beats.forEach((beat, i) => expect(Math.abs(beat.time - (BEEPS[i] as number))).toBeLessThanOrEqual(0.03));
    expect(beats.bpm).toBeCloseTo(120, -1);

    const palette = paletteFileSchema.parse(readJson(summary.files.palette));
    const dominant = palette.scenes.map((scene) => rgb(scene.colors[0]?.hex ?? '#808080'));
    expect(dominant[0]?.[0]).toBeGreaterThan(200); // red
    expect(dominant[0]?.[1]).toBeLessThan(40);
    expect(Math.min(...(dominant[1] ?? [0]))).toBeGreaterThan(220); // white
    expect(Math.max(...(dominant[2] ?? [255]))).toBeLessThan(35); // black

    expect(existsSync(path.join(workDir, summary.files.contactSheet))).toBe(true);
    expect(readdirSync(path.join(workDir, summary.directory)).filter((n) => n.startsWith('.'))).toEqual(['.source']);
  });

  it('re-analyzing replaces earlier output, including frames sampled at another fps', async () => {
    const first = await runCli(['--json', 'analyze', 'Synthetic Spot.mp4', '--name', 'rerun']);
    expect(first.exitCode, first.stderr).toBe(0);

    const second = await runCli(['analyze', 'Synthetic Spot.mp4', '--name', 'rerun', '--fps', '2', '--scene-threshold', '0.5']);

    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).toContain('.bayaan/reference/rerun');
    const framesRoot = path.join(workDir, '.bayaan', 'reference', 'rerun', 'frames');
    expect(readdirSync(framesRoot)).toEqual(['2']);
    expect(Math.abs(readdirSync(path.join(framesRoot, '2')).length - DURATION * 2)).toBeLessThanOrEqual(1);
    expect(scenesFileSchema.parse(readJson('.bayaan/reference/rerun/scenes.json')).threshold).toBe(0.5);
  });

  it('writes an empty beats list for a video without audio', async () => {
    const result = await runCli(['--json', 'analyze', 'silent.mp4']);

    expect(result.exitCode, result.stderr).toBe(0);
    const summary = analyzeResultSchema.parse(JSON.parse(result.stdout));
    expect(summary.meta.audioStreams).toBe(0);
    expect(beatsFileSchema.parse(readJson(summary.files.beats))).toMatchObject({ audioStream: null, beats: [], bpm: null });
  });

  it('exits 1 with a JSON error when the video does not exist', async () => {
    const result = await runCli(['--json', 'analyze', 'missing.mp4']);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('missing.mp4') });
  });

  it('exits 1 on an out-of-range --fps without touching the workspace', async () => {
    const result = await runCli(['analyze', 'silent.mp4', '--name', 'bad-fps', '--fps', '0']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('fps');
    expect(existsSync(path.join(workDir, '.bayaan', 'reference', 'bad-fps'))).toBe(false);
  });
});

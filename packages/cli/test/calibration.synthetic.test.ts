import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeVideo,
  checkVideo,
  createOutput,
  diffRange,
  resolveFfmpeg,
  type BeatsFile,
  type ScenesFile,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(packageDir, '.test-tmp', 'calibration-synthetic');
const FPS = 30;
const SIZE = '320x180';

const shot = (source: string, label: string, duration: number) =>
  `${source},trim=duration=${duration},setpts=PTS-STARTPTS[${label}]`;

const baseShots = (size: string, fps: number) => ({
  a: `testsrc2=s=${size}:r=${fps}`,
  b: `mandelbrot=s=${size}:r=${fps}`,
  c: `life=s=${size}:r=${fps}:seed=7:mold=10:ratio=0.3:life_color=#ff00ff:death_color=#003300`,
  d: `cellauto=s=${size}:r=${fps}:rule=110`,
});

const overlaps = (w: { from: number; to: number }, from: number, to: number) => w.from < to && from < w.to;

async function makeVideo(ffmpeg: string, graph: string, file: string, fps = FPS, audioGraph?: string): Promise<void> {
  const args = ['-v', 'error', '-y', '-filter_complex', graph, '-map', '[v]'];
  if (audioGraph) {
    args.push('-f', 'lavfi', '-i', audioGraph, '-map', '0:a', '-shortest', '-c:a', 'aac');
  }
  args.push('-r', String(fps), '-c:v', 'mpeg4', '-q:v', '3', path.join(workDir, file));
  await execa(ffmpeg, args);
}

describe('synthetic signal accuracy & calibration suite', () => {
  const silent = createOutput({}, { stdout: { write: () => true }, stderr: { write: () => true } });
  let ffmpegPath = '';

  beforeAll(async () => {
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });
    ffmpegPath = ffmpeg.path;

    const s = baseShots(SIZE, FPS);
    const refGraph = [
      shot(s.a, 'a', 2),
      shot(s.b, 'b', 2),
      shot(s.c, 'c', 2),
      shot(s.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    // Clean brand remap: hue-shifted / negated palette with identical cut timing & motion cadence.
    const brandGraph = [
      shot(s.a, 'a', 2),
      shot(s.b, 'b', 2),
      shot(s.c, 'c', 2),
      shot(s.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,negate,hue=h=90,format=yuv420p[v]',
    ].join(';');

    // Cross-FPS (60 fps) and cross-resolution (640x360) clean recreation of the same motion.
    const hi = baseShots('640x360', FPS);
    const crossFpsGraph = [
      shot(hi.a, 'a', 2),
      shot(hi.b, 'b', 2),
      shot(hi.c, 'c', 2),
      shot(hi.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,fps=60,format=yuv420p[v]',
    ].join(';');

    // Small timing fault: 4s cut delayed by +0.20s (4.20s) while keeping total duration 8s.
    const shift200Graph = [
      shot(s.a, 'a', 2),
      shot(s.b, 'b', 2.2),
      shot(s.c, 'c', 1.8),
      shot(s.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    // Motion/easing fault with identical cut timestamps (2, 4, 6s):
    // Freeze the interior 4.25–5.75s of shot c (testsrc2-style moving sweep) while keeping 4.0s and 6.0s cuts exact.
    const motionRefShot = `testsrc2=s=${SIZE}:r=${FPS}:d=2[c]`;
    const motionRefGraph = [
      shot(s.a, 'a', 2),
      shot(s.b, 'b', 2),
      motionRefShot,
      shot(s.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
    ].join(';');
    const motionFaultGraph = [
      shot(s.a, 'a', 2),
      shot(s.b, 'b', 2),
      `testsrc2=s=${SIZE}:r=${FPS}:d=2,split=3[c0][c1][c2];[c0]trim=0:0.25,setpts=PTS-STARTPTS[ca];[c1]trim=0.25:0.3,setpts=PTS-STARTPTS,loop=loop=60:size=1:start=0,setpts=N/${FPS}/TB,trim=duration=1.5[cb];[c2]trim=1.75:2,setpts=PTS-STARTPTS[cc];[ca][cb][cc]concat=n=3:v=1:a=0[c]`,
      shot(s.d, 'd', 2),
      '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    // Weak same-color cut: black frame where an 80x60 light-gray panel appears at 2.0s (between 0.1 and 0.3 scene score).
    const weakCutGraph = [
      `color=c=black:s=${SIZE}:r=${FPS}:d=2[a]`,
      `color=c=black:s=${SIZE}:r=${FPS}:d=2,drawbox=x=120:y=60:w=80:h=60:color=#c0c0c0:t=fill[b]`,
      '[a][b]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    await Promise.all([
      makeVideo(ffmpegPath, refGraph, 'ref.mp4'),
      makeVideo(ffmpegPath, brandGraph, 'brand-remap.mp4'),
      makeVideo(ffmpegPath, crossFpsGraph, 'cross-fps-res.mp4', 60),
      makeVideo(ffmpegPath, shift200Graph, 'shift-200ms.mp4'),
      makeVideo(ffmpegPath, motionRefGraph, 'motion-ref.mp4'),
      makeVideo(ffmpegPath, motionFaultGraph, 'motion-fault.mp4'),
      makeVideo(ffmpegPath, weakCutGraph, 'weak-cut.mp4'),
      // 4s synthetic 120 BPM pulse track (sharp 50ms 440Hz burst every 0.5s).
      execa(ffmpegPath, [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', `color=c=black:s=160x90:r=${FPS}:d=4`,
        '-f', 'lavfi', '-i', 'aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.8*sin(2*PI*440*t)\\,0):s=22050:d=4',
        '-c:v', 'mpeg4', '-c:a', 'aac',
        path.join(workDir, 'beat-120bpm.mp4'),
      ]),
    ]);
  }, 60_000);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  const runDeps = () => ({
    cwd: workDir,
    resolve: { env: {}, findOnPath: () => undefined },
  });

  it('passes clean brand-remapped recreation (palette inverted/hue-shifted) with cuts matched at 0s', async () => {
    const check = await checkVideo({ ref: 'ref.mp4', render: 'brand-remap.mp4' }, silent, runDeps());

    expect(check.drift).toBe(false);
    expect(check.score).toBeLessThan(0.2);
    expect(check.cuts.filter((c) => c.status === 'matched')).toHaveLength(3);
    expect(check.cuts.every((c) => c.offset !== null && Math.abs(c.offset) <= 0.05)).toBe(true);
  });

  it('passes clean cross-FPS (60 vs 30) and cross-resolution (640x360 vs 320x180) recreation', async () => {
    const check = await checkVideo({ ref: 'ref.mp4', render: 'cross-fps-res.mp4' }, silent, runDeps());

    expect(check.drift).toBe(false);
    expect(check.score).toBeLessThan(0.25);
    expect(check.cuts.filter((c) => c.status === 'matched')).toHaveLength(3);
  });

  it('detects and localizes a +0.20s cut shift and reports accurate direction and magnitude', async () => {
    const check = await checkVideo({ ref: 'ref.mp4', render: 'shift-200ms.mp4' }, silent, runDeps());

    // Note: a 0.20s shift with matched motion/luma can sit below the 0.35 check gate (0.258 here),
    // yet still ranks the broken window #1 and triggers drift (>0.30) in `bayaan diff`.
    expect(overlaps(check.top[0]!, 3.5, 4.5)).toBe(true);
    const shiftedCut = check.cuts.find((c) => c.ref !== null && Math.abs(c.ref - 4) < 0.1);
    expect(shiftedCut?.offset).toBeCloseTo(0.2, 1);

    const diff = await diffRange({ from: '3', to: '5', ref: 'ref.mp4', render: 'shift-200ms.mp4' }, silent, runDeps());
    expect(diff.drift).toBe(true);
    const cutHint = diff.hints.find((h) => h.kind === 'cut');
    expect(cutHint?.message).toMatch(/0\.2\ds late/);
  });

  it('ranks motion mismatch #1 when cut timestamps match (2, 4, 6s) but shot motion is frozen', async () => {
    const check = await checkVideo({ ref: 'motion-ref.mp4', render: 'motion-fault.mp4' }, silent, runDeps());

    // Even when a pure motion freeze with constant luma stays below the 0.35 check gate,
    // the ranking still surfaces the frozen window #1 with `motion` as main component.
    expect(check.cuts.filter((c) => c.status === 'matched')).toHaveLength(3);
    expect(overlaps(check.top[0]!, 4, 6)).toBe(true);
    expect(check.top[0]!.main).toBe('motion');
    expect(check.top[0]!.components.motion.score).toBeGreaterThan(0.2);
  });

  it('recovers weak same-color cuts when lowering --scene-threshold from 0.3 to 0.1', async () => {
    const strict = await analyzeVideo('weak-cut.mp4', { name: 'weak-default', sceneThreshold: 0.3 }, {
      ...runDeps(),
    });
    const sensitive = await analyzeVideo('weak-cut.mp4', { name: 'weak-low', sceneThreshold: 0.1 }, {
      ...runDeps(),
    });

    const readScenes = async (name: string) =>
      JSON.parse(await readFile(path.join(workDir, '.bayaan', 'reference', name, 'scenes.json'), 'utf8')) as ScenesFile;

    expect(strict.counts.cuts).toBe(0);
    expect(sensitive.counts.cuts).toBe(1);
    const scenes = await readScenes('weak-low');
    expect(scenes.cuts[0]?.time).toBeCloseTo(2, 1);
  });

  it('estimates BPM accurately on a synthetic 120 BPM audio pulse track', async () => {
    const result = await analyzeVideo('beat-120bpm.mp4', { name: 'beat-120' }, runDeps());

    expect(existsSync(path.join(workDir, '.bayaan', 'reference', 'beat-120', 'beats.json'))).toBe(true);
    const beats = JSON.parse(
      await readFile(path.join(workDir, '.bayaan', 'reference', 'beat-120', 'beats.json'), 'utf8'),
    ) as BeatsFile;

    expect(result.counts.beats).toBeGreaterThanOrEqual(6);
    expect(beats.bpm).not.toBeNull();
    expect(Math.abs((beats.bpm as number) - 120)).toBeLessThanOrEqual(3);
  });
});

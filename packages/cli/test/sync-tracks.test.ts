import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exec,
  fftCrossCorrelate,
  matchPhraseAnchors,
  profileTracks,
  resolveFfmpeg,
  syncFootage,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let workDir: string;
let masterWav: string;
let lateTargetWav: string;
let earlyTargetWav: string;
let multiTrackMkv: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'sync-tracks-'));
  masterWav = path.join(workDir, 'master.wav');
  lateTargetWav = path.join(workDir, 'target-late.wav');
  earlyTargetWav = path.join(workDir, 'target-early.wav');
  multiTrackMkv = path.join(workDir, 'obs-multi.mkv');

  const ffmpeg = await resolveFfmpeg();
  // Aperiodic distinctive burst pattern so envelope cross-correlation has one sharp unique peak.
  const pattern =
    '0.8*sin(2*PI*440*t)*(between(t\\,1.0\\,1.25)+between(t\\,2.1\\,2.55)+between(t\\,3.7\\,3.95)+between(t\\,5.3\\,5.8))';

  const make = async (args: string[], label: string) => {
    const r = await exec(ffmpeg.path, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    if (r.exitCode !== 0) throw new Error(`${label} failed: ${r.stderr}`);
  };

  // Master: bursts at t = 1.0, 2.1, 3.7, 5.3 (duration 8s)
  await make(['-f', 'lavfi', '-i', `aevalsrc=${pattern}:s=8000:d=8`, masterWav], 'master');

  // Target starts 1.5s AFTER master -> bursts happen at local t - 1.5s -> master_time = local_time + 1.5
  const latePattern =
    '0.8*sin(2*PI*440*t)*(between(t\\,1.0-1.5\\,1.25-1.5)+between(t\\,2.1-1.5\\,2.55-1.5)+between(t\\,3.7-1.5\\,3.95-1.5)+between(t\\,5.3-1.5\\,5.8-1.5))';
  await make(['-f', 'lavfi', '-i', `aevalsrc=${latePattern}:s=8000:d=6.5`, lateTargetWav], 'late');

  // Target starts 1.5s BEFORE master -> bursts happen at local t + 1.5s -> master_time = local_time - 1.5
  const earlyPattern =
    '0.8*sin(2*PI*440*t)*(between(t\\,2.5\\,2.75)+between(t\\,3.6\\,4.05)+between(t\\,5.2\\,5.45)+between(t\\,6.8\\,7.3))';
  await make(['-f', 'lavfi', '-i', `aevalsrc=${earlyPattern}:s=8000:d=9.5`, earlyTargetWav], 'early');

  // Multi-track MKV: track 0 = pattern (distinct), track 1 = exact copy (duplicate), track 2 = silence (silent)
  await make(
    [
      '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=2',
      '-f', 'lavfi', '-i', 'aevalsrc=0.7*sin(2*PI*440*t)*gt(sin(2*PI*3*t)\\,0.3):s=8000:d=2',
      '-f', 'lavfi', '-i', 'aevalsrc=0.7*sin(2*PI*440*t)*gt(sin(2*PI*3*t)\\,0.3):s=8000:d=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2',
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a',
      '-c:v', 'mpeg4', '-c:a', 'pcm_s16le',
      multiTrackMkv,
    ],
    'multi-mkv',
  );
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bayaan tracks and sync (#22)', () => {
  it('profiles OBS-style multi-track streams as distinct, duplicate, and silent', async () => {
    const res = await profileTracks([multiTrackMkv], { cwd: workDir });
    expect(res.tracks).toHaveLength(3);
    expect(res.tracks[0]?.label).toBe('distinct');
    expect(res.tracks[1]?.label).toBe('duplicate');
    expect(res.tracks[1]?.duplicateOf).toBe(res.tracks[0]?.id);
    expect(res.tracks[2]?.label).toBe('silent');
    expect(res.correlations[0]?.correlation).toBeGreaterThanOrEqual(0.99);
  }, 30_000);

  it('recovers positive and negative offsets with exact sign convention (master_time = local_time + offset)', async () => {
    const m = new Float64Array(400);
    const t = new Float64Array(400);
    m[100] = 1;
    t[40] = 1;
    expect(fftCrossCorrelate(m, t, 10).offsetSeconds).toBeCloseTo(6, 1);

    const synced = await syncFootage([lateTargetWav, earlyTargetWav], { master: masterWav }, { cwd: workDir });
    expect(synced.convention).toBe('master_time = local_time + offsetSeconds');
    expect(existsSync(path.join(workDir, synced.outFile))).toBe(true);
    expect(Math.abs(synced.offsets[0]!.offsetSeconds - 1.5)).toBeLessThanOrEqual(0.08);
    expect(Math.abs(synced.offsets[1]!.offsetSeconds - -1.5)).toBeLessThanOrEqual(0.08);
    expect(synced.offsets[0]!.zScore).toBeGreaterThan(4);
  }, 30_000);

  it('uses transcript phrase anchors to rescue false envelope correlation peaks', async () => {
    const txDir = path.join(workDir, 'transcripts');
    mkdirSync(txDir, { recursive: true });
    writeFileSync(
      path.join(txDir, 'master.json'),
      JSON.stringify({
        source: 'master.wav',
        provider: 'test',
        offsetS: 0,
        language: 'en',
        segments: [
          { start: 10, end: 12, text: 'alright boys let us start round one', words: [] },
          { start: 25, end: 27, text: 'watch out behind the red door', words: [] },
        ],
      }),
    );
    writeFileSync(
      path.join(txDir, 'target-late.json'),
      JSON.stringify({
        source: 'target-late.wav',
        provider: 'test',
        offsetS: 0,
        language: 'en',
        segments: [
          { start: 2.5, end: 4.5, text: 'alright boys let us start round one', words: [] },
          { start: 17.5, end: 19.5, text: 'watch out behind the red door', words: [] },
        ],
      }),
    );

    const anchor = matchPhraseAnchors(
      { source: 'm', provider: 'test', offsetS: 0, language: 'en', segments: [{ start: 10, end: 12, text: 'alright boys let us go', words: [] }] },
      { source: 't', provider: 'test', offsetS: 0, language: 'en', segments: [{ start: 4, end: 6, text: 'alright boys let us go', words: [] }] },
    );
    expect(anchor?.offsetSeconds).toBeCloseTo(6, 1);

    const rescued = await syncFootage([lateTargetWav], { master: masterWav, transcripts: txDir }, { cwd: workDir });
    expect(rescued.offsets[0]?.method).toBe('phrase-anchor');
    expect(rescued.offsets[0]?.falsePeakRescued).toBe(true);
    expect(rescued.offsets[0]?.offsetSeconds).toBeCloseTo(7.5, 1);
  }, 30_000);
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audioBuildSchema, buildAudio } from '../src/commands/audio-build.js';
import { audioProfileSchema } from '../src/audio/profile.js';
import { addSection, duckMusic, planScore, RATE, sectionSchema } from '../src/audio/score.js';
import { parseAudioTimeline } from '../src/audio/timeline.js';
import { resolveFfmpeg } from '../src/ffmpeg/resolve.js';
import { exec } from '../src/ffmpeg/run.js';

let root: string;
let ffmpeg: string;
const file = (name: string) => path.join(root, name);
const timeline = (cut = 30) => `export const FPS = 30;
export const DURATION_IN_FRAMES = 120;
export const scenes = [
  {id: "open", from: 0, durationInFrames: ${cut}},
  {id: "drop", from: ${cut}, durationInFrames: ${90 - cut}},
  {id: "joke", from: 90, durationInFrames: 30},
] as const;`;
const music = {
  src: 'song.wav',
  sections: [{ act: 'open' }, { act: 'drop', srcStart: 1, crossfade: 0.2 }, { act: 'joke', mode: 'silence' }],
  license: { title: 'Example', artist: 'Test', license: 'Own', sourceUrl: 'https://example.org/test', creditLine: 'Test tone' },
};
const config = {
  music, ducking: { under: ['vo_*'], amountDb: -9, lowpassHz: 3200 },
  sfx: [{ type: 'tick', at: 'drop.start' }], master: { targetLufs: -16, truePeakDb: -1.2 },
};

async function convert(args: string[]) {
  const result = await exec(ffmpeg, ['-v', 'error', '-y', ...args], { cwd: root });
  if (result.exitCode !== 0) throw new Error(result.stderr);
}

async function pcm(name: string) {
  await convert(['-i', name, '-ac', '1', '-f', 's16le', 'test.raw']);
  const buffer = readFileSync(file('test.raw'));
  return new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2);
}

beforeAll(async () => {
  ffmpeg = (await resolveFfmpeg()).path;
  mkdirSync('.test-tmp', { recursive: true });
  root = mkdtempSync(path.resolve('.test-tmp/audio-build-'));
  for (const dir of ['public/audio', 'src', '.bayaan']) mkdirSync(file(dir), { recursive: true });
  writeFileSync(file('src/timeline.ts'), timeline());
  writeFileSync(file('.bayaan/audio.json'), JSON.stringify(config));
  await convert(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5', 'song.wav']);
  await convert(['-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,0.4\\,0.9)\\,0.3*sin(2*PI*330*t)\\,0):s=48000:d=4', 'public/audio/vo_1.wav']);
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

describe('audio build', () => {
  it('accepts global JSON flags on either side of nested CLI commands and rebuilds the same stems', async () => {
    const cli = path.resolve('dist/cli.js');
    const profile = await exec(process.execPath, [cli, '--json', 'audio', 'profile', music.src, '--window', '1'], { cwd: root });
    expect(profile.exitCode, profile.stderr).toBe(0);
    expect(audioProfileSchema.parse(JSON.parse(profile.stdout)).curve).toHaveLength(5);
    const built = await exec(process.execPath, [cli, 'audio', 'build', '--project', root, '--json']);
    expect(built.exitCode, built.stderr).toBe(0);
    const result = audioBuildSchema.parse(JSON.parse(built.stdout));
    expect(result.files.mix).toBe('public/audio/mix.wav');
    const manifest = readFileSync(file('.bayaan/audio-licenses.json'), 'utf8');
    await buildAudio(undefined, root);
    expect(readFileSync(file('.bayaan/audio-licenses.json'), 'utf8')).toBe(manifest);
  });

  it('compiles ducked stems, silence, credits and a verified mix; follows changed frame boundaries', async () => {
    const result = await buildAudio(undefined, root);
    expect(result.samples).toBe(4 * RATE);
    expect(result.ducking?.activeSeconds).toBeCloseTo(0.5, 1);
    expect(result.measured!.truePeakDbfs).toBeLessThanOrEqual(-1.2);
    expect(readFileSync(file('.bayaan/CREDITS.md'), 'utf8')).toContain('Test tone');
    const bed = await pcm(result.files.bed);
    expect(bed).toHaveLength(4 * RATE);
    expect(bed.slice(RATE * 3).every(n => n === 0)).toBe(true);
    expect(Math.max(...bed.slice(RATE * 0.6, RATE * 0.8))).toBeLessThan(Math.max(...bed.slice(0, 9600)) * 0.45);
    const first = await pcm(result.files.sfx);
    expect(first.findIndex(n => n !== 0)).toBe(RATE);
    writeFileSync(file('src/timeline.ts'), timeline(45));
    const next = await buildAudio(undefined, root);
    const shifted = await pcm(next.files.sfx);
    expect(shifted.findIndex(n => n !== 0)).toBe(1.5 * RATE);
    expect(shifted.slice(72000, 74000)).toEqual(first.slice(48000, 50000));
    expect(await pcm(next.files.mix)).toHaveLength(4 * RATE);
  });

  it('crossfades using the outgoing handle and rejects non-adjacent or overlapping sections', () => {
    const parsed = parseAudioTimeline(timeline());
    const sections = music.sections.map(item => sectionSchema.parse(item));
    const plan = planScore(parsed, sections);
    const bed = new Float32Array(8 * RATE);
    addSection(bed, new Float32Array(4 * RATE).fill(1), plan[0]!);
    addSection(bed, new Float32Array(4 * RATE).fill(-1), plan[1]!);
    expect(bed[2 * RATE]).toBe(1);
    expect(bed[105600]).toBeCloseTo(0);
    expect(bed[115200]).toBe(-1);
    expect(() => planScore(parsed, sections.slice(1))).toThrow(/Crossfade/);
    expect(() => planScore(parsed, [...sections, sections[0]!])).toThrow(/Overlapping/);
    expect(() => planScore(parsed, [{ ...sections[0]!, act: 'missing' }])).toThrow(/Unknown/);
  });

  it('leaves music unaltered during sustained voice silence', () => {
    const bed = new Float32Array(1000).fill(0.5);
    const summary = duckMusic(bed, new Float32Array(1000), { under: ['vo_*'], amountDb: -6, thresholdDb: -40 });
    expect(summary).toEqual({ activeSeconds: 0, voiceOverMusicDb: null });
    expect(bed.every(n => n === 0.5)).toBe(true);
  });

  it('rejects invalid recipes and source overflow without replacing previous stems', async () => {
    const output = file('public/audio/score_bed.wav');
    writeFileSync(output, 'keep');
    for (const [src, message] of [['song.wav', 'EOF'], ['../song.wav', 'Unsafe'], ['public/audio/reference.wav', 'timing guide']]) {
      writeFileSync(file('bad.json'), JSON.stringify({ music: { src, sections: [{ act: 'open', srcStart: 4.9 }] } }));
      await expect(buildAudio('bad.json', root)).rejects.toThrow(message);
      expect(readFileSync(output, 'utf8')).toBe('keep');
    }
    const manifest = file('.bayaan/audio-licenses.json');
    writeFileSync(manifest, '{bad');
    await expect(buildAudio(undefined, root)).rejects.toThrow(/audio-licenses/);
    expect(readFileSync(manifest, 'utf8')).toBe('{bad');
    expect(readFileSync(output, 'utf8')).toBe('keep');
  });
});

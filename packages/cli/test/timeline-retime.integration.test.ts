import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildAudio } from '../src/commands/audio-build.js';
import { retimeResultSchema, retimeTimeline, rollResultSchema, rollTimeline } from '../src/commands/timeline-retime.js';
import { resolveFfmpeg } from '../src/ffmpeg/resolve.js';
import { exec } from '../src/ffmpeg/run.js';

const source = `export const FPS = 30;
export const DURATION_IN_FRAMES = 90;
export const scenes = [
  {id: "open", from: 0, durationInFrames: 30, refRange: [0, 1]},
  {id: "talk", from: 30, durationInFrames: 30, refRange: [1, 2]},
  {id: "end", from: 60, durationInFrames: 30, refRange: [2, 3]},
];
export const acts = [{id: "outro", from: 60, durationInFrames: 30}];
export const beats = [0, 30, 60];
`;
const recipe = {
  music: { src: 'song.wav', sections: [{ act: 'outro' }] },
  sfx: [{ type: 'tick', at: 'talk.start' }],
  ducking: { under: ['vo_*'] },
};
const timeline = 'src/timeline.ts';
const config = '.bayaan/audio.json';
let root: string;
const file = (name: string) => path.join(root, name);
const read = (name: string) => readFileSync(file(name), 'utf8');
const options = () => ({ project: root, scene: 'open', frames: 45 });
beforeEach(() => {
  mkdirSync('.test-tmp', { recursive: true });
  root = mkdtempSync(path.resolve('.test-tmp/retime-'));
  for (const dir of ['src', 'public/audio', '.bayaan']) mkdirSync(file(dir), { recursive: true });
  writeFileSync(file(timeline), source);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function convert(...args: string[]) {
  const result = await exec((await resolveFfmpeg()).path, ['-v', 'error', '-y', ...args], { cwd: root });
  expect(result.exitCode, result.stderr).toBe(0);
}

async function audio() {
  writeFileSync(file(config), JSON.stringify(recipe));
  await convert('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=3', 'song.wav');
  await convert('-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,1.25\\,1.5)\\,0.3\\,0):s=48000:d=3', 'public/audio/vo_1.wav');
}

async function samples(name: string) {
  await convert('-i', `public/audio/${name}.wav`, '-ac', '1', '-f', 's16le', 'probe.raw');
  const pcm = readFileSync(file('probe.raw'));
  return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
}

it('previews without writing, ripples music, SFX and dialogue, and reproduces the mix on rebuild', async () => {
  await audio();
  const voice = readFileSync(file('public/audio/vo_1.wav'));
  const args = [path.resolve('dist/cli.js'), 'timeline', 'retime', '--scene', 'open', '--seconds', '1.5', '--json'];
  const preview = await exec(process.execPath, [...args, '--dry-run'], { cwd: root });
  expect(preview.exitCode, preview.stderr || preview.stdout).toBe(0);
  const plan = retimeResultSchema.parse(JSON.parse(preview.stdout));
  expect(plan).toMatchObject({ dryRun: true, delta: 15, newDuration: 105, movedBeats: 2, audio: { samples: 168000 } });
  expect(read(timeline)).toBe(source);
  expect(read(config)).toBe(JSON.stringify(recipe));
  expect(readdirSync(file('public/audio'))).toEqual(['vo_1.wav']);
  expect(readdirSync(file('.bayaan'))).toEqual(['audio.json']);

  const apply = await exec(process.execPath, args, { cwd: root });
  expect(apply.exitCode, apply.stderr || apply.stdout).toBe(0);
  expect(JSON.parse(apply.stdout)).toEqual({ ...plan, dryRun: false });
  expect(read(timeline)).toContain('id: "talk", from: 45, durationInFrames: 30, refRange: [1, 2]');
  expect(read(timeline)).toContain('id: "outro", from: 75');
  expect((await samples('score_bed')).findIndex(n => n !== 0)).toBe(120001);
  expect((await samples('sfx_stem')).findIndex(n => n !== 0)).toBe(72000);
  const mix = await samples('mix');
  expect(mix[60000]).toBe(0);
  expect(mix[84000]).toBeGreaterThan(1000);
  const manifest = read('.bayaan/audio-licenses.json');
  await buildAudio(undefined, root);
  expect(read('.bayaan/audio-licenses.json')).toBe(manifest);
  expect(await retimeTimeline(options())).toMatchObject({ delta: 0, changes: [], files: [], audio: null });
  await retimeTimeline({ ...options(), frames: 15 });
  expect((await samples('mix'))[36000]).toBeGreaterThan(1000);
  await retimeTimeline({ ...options(), frames: 30 });
  expect(JSON.parse(read(config))).toEqual(recipe);
  expect(readFileSync(file('public/audio/vo_1.wav')).equals(voice)).toBe(true);
  expect(read(timeline)).toBe(source);
}, 30000);

it('rolls only the selected cut and its tick while dialogue and the later music stay fixed', async () => {
  await audio();
  const args = [path.resolve('dist/cli.js'), 'timeline', 'roll', '--from-frame', '30', '--to-frame', '24', '--json'];
  const preview = await exec(process.execPath, [...args, '--dry-run'], { cwd: root });
  expect(preview.exitCode, preview.stderr || preview.stdout).toBe(0);
  const plan = rollResultSchema.parse(JSON.parse(preview.stdout));
  expect(plan).toMatchObject({
    dryRun: true, scene: 'open', nextScene: 'talk', fromFrame: 30, toFrame: 24,
    oldDuration: 90, newDuration: 90, delta: -6, audio: { samples: 144000 },
  });
  expect(read(timeline)).toBe(source);
  expect(readdirSync(file('public/audio'))).toEqual(['vo_1.wav']);
  expect(readdirSync(file('.bayaan'))).toEqual(['audio.json']);
  const apply = await exec(process.execPath, args, { cwd: root });
  expect(apply.exitCode, apply.stderr || apply.stdout).toBe(0);
  expect(JSON.parse(apply.stdout)).toEqual({ ...plan, dryRun: false });
  expect(read(timeline)).toContain('id: "talk", from: 24, durationInFrames: 36, refRange: [1, 2]');
  expect(read(config)).toBe(JSON.stringify(recipe));
  expect((await samples('sfx_stem')).findIndex(n => n !== 0)).toBe(38400);
  expect((await samples('score_bed')).findIndex(n => n !== 0)).toBe(96001);
  const mix = await samples('mix');
  expect(mix[59999]).toBe(0);
  expect(mix[60000]).toBeGreaterThan(1000);
  expect(await rollTimeline({ project: root, fromFrame: 24, toFrame: 24 })).toMatchObject({ files: [], audio: null });
  await expect(rollTimeline({ project: root, fromFrame: 30, toFrame: 24 })).rejects.toThrow(/No shared/);
}, 30000);

it('refuses to move a prior ripple voice splice or publish a failed audio rebuild', async () => {
  await audio();
  await retimeTimeline(options());
  const args = { project: root, fromFrame: 45, toFrame: 40 };
  const edited = read(timeline);
  const mix = readFileSync(file('public/audio/mix.wav'));
  await expect(rollTimeline(args)).rejects.toThrow(/voice splice/);
  rmSync(file('song.wav'));
  await expect(rollTimeline({ ...args, fromFrame: 75, toFrame: 70 })).rejects.toThrow(/song.wav/);
  expect(read(timeline)).toBe(edited);
  expect(readFileSync(file('public/audio/mix.wav')).equals(mix)).toBe(true);
});

it('keeps the entire project intact when a lengthened scene runs past the song', async () => {
  await audio();
  await buildAudio(undefined, root);
  const saved = [timeline, config, '.bayaan/audio-licenses.json', '.bayaan/CREDITS.md',
    'public/audio/score_bed.wav', 'public/audio/sfx_stem.wav', 'public/audio/mix.wav'];
  const before = saved.map(name => readFileSync(file(name)));
  for (const dryRun of [true, false]) {
    await expect(retimeTimeline({ ...options(), dryRun, scene: 'end', frames: 120 })).rejects.toThrow(/EOF/);
    saved.forEach((name, i) => expect(readFileSync(file(name)).equals(before[i]!)).toBe(true));
  }
});

it('supports timeline-only projects and rejects missing recipes when stems would go stale', async () => {
  await expect(retimeTimeline({ ...options(), config: 'missing.json' })).rejects.toThrow(/Missing audio recipe/);
  await expect(retimeTimeline({ ...options(), config: '../outside.json' })).rejects.toThrow(/Unsafe/);
  await expect(retimeTimeline({ ...options(), seconds: 1 })).rejects.toThrow(/exactly one/);
  expect(await retimeTimeline(options())).toMatchObject({ delta: 15, files: [timeline], audio: null });
  const edited = read(timeline);
  writeFileSync(file('public/audio/score_bed.wav'), 'old');
  await expect(retimeTimeline({ ...options(), frames: 42 })).rejects.toThrow(/stale/);
  expect(read(timeline)).toBe(edited);
});

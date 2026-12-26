import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditAudioLicenses } from '../src/audio/licenses.js';
import { audioProfileSchema } from '../src/audio/profile.js';
import { addSection, duckMusic, planScore, RATE, sectionSchema } from '../src/audio/score.js';
import { renderSfxStem } from '../src/audio/sfx.js';
import { parseAudioTimeline } from '../src/audio/timeline.js';
import { audioBuildSchema, buildAudio } from '../src/commands/audio-build.js';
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

  it('supports stereo WAV sample SFX cues, SFX-only mixes without music, and SFX license attribution', async () => {
    rmSync(file('.bayaan/audio-licenses.json'), { force: true });
    writeFileSync(file('src/timeline.ts'), timeline());
    await convert(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.4', 'work_whoosh.wav']);
    const sfxLicense = {
      title: 'Room Whoosh',
      artist: 'Foley Lab',
      license: 'CC-BY',
      sourceUrl: 'https://example.org/whoosh',
      creditLine: 'SFX: "Room Whoosh" by Foley Lab (CC-BY)',
    };
    writeFileSync(file('sfx-only.json'), JSON.stringify({
      sfx: [
        { src: 'work_whoosh.wav', at: 'open.start', gain: 0.8, pan: -0.5, fadeInS: 0.01, fadeOutS: 0.02, license: sfxLicense },
        { src: 'work_whoosh.wav', during: 'drop', everyS: 0.3, durationS: 0.15, gain: 0.6, license: sfxLicense },
      ],
    }));
    const result = await buildAudio('sfx-only.json', root);
    expect(result.sections).toEqual([]);
    expect(result.sfxChannels).toBe(2);
    expect(result.warnings).toEqual([]);
    const manifestJson = JSON.parse(readFileSync(file('.bayaan/audio-licenses.json'), 'utf8')) as {
      tracks: Array<{ file: string; creditLine?: string }>;
    };
    expect(manifestJson.tracks.some((t) => t.file === 'work_whoosh.wav' && t.creditLine === sfxLicense.creditLine)).toBe(true);
    expect(readFileSync(file('.bayaan/CREDITS.md'), 'utf8')).toContain(sfxLicense.creditLine);
    const sfxPcm = await pcm(result.files.sfx);
    expect(sfxPcm.slice(0, RATE * 0.4).some((v) => v !== 0)).toBe(true);
    expect(await pcm(result.files.bed)).toSatisfy((arr: Int16Array) => arr.every((v) => v === 0));

    // Verify stereo L/R panning separation and unity-capped gain on rendered stem.
    await convert(['-i', result.files.sfx, '-ac', '2', '-f', 's16le', 'stereo.raw']);
    const stereoBuf = readFileSync(file('stereo.raw'));
    const stereo = new Int16Array(stereoBuf.buffer, stereoBuf.byteOffset, stereoBuf.byteLength / 2);
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < RATE * 0.35; i++) {
      sumL += Math.abs(stereo[i * 2]!);
      sumR += Math.abs(stereo[i * 2 + 1]!);
    }
    expect(sumL).toBeGreaterThan(sumR * 1.25);

    // SFX-only mix.wav passes auditAudioLicenses when all SFX samples are licensed, and flags missing/stale SFX licenses.
    const cleanAudit = await auditAudioLicenses(root, [{ file: 'src/Root.tsx', line: 1, asset: 'audio/mix.wav' }]);
    expect(cleanAudit).toEqual([]);

    writeFileSync(file('sfx-unlicensed.json'), JSON.stringify({
      sfx: [{ src: 'work_whoosh.wav', at: 'open.start', gain: 0.8 }],
    }));
    // Replace bytes so retained license from prior build does not carry over.
    await convert(['-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.4', 'work_whoosh.wav']);
    await buildAudio('sfx-unlicensed.json', root);
    const unlicensedAudit = await auditAudioLicenses(root, [{ file: 'src/Root.tsx', line: 1, asset: 'audio/mix.wav' }]);
    expect(unlicensedAudit.some((f) => f.code === 'audio-license-missing')).toBe(true);
  });

  it('caches decoded SFX samples per (src, srcStartS), caps pan at unity, and applies micro-fades on trimmed hits', async () => {
    const parsed = parseAudioTimeline(timeline());
    let loaderCalls = 0;
    const result = await renderSfxStem(
      [
        { src: 'hit.wav', at: 'open.start', srcStartS: 0.1, durationS: 0.05, gain: 1, pan: -1 },
        { src: 'hit.wav', at: 'drop.start', srcStartS: 0.1, durationS: 0.1, gain: 1, pan: 1 },
      ],
      parsed,
      RATE,
      async ({ maxSamples }) => {
        loaderCalls += 1;
        // Return a constant +1.0 stereo DC block longer than requested duration to trigger truncation micro-fade.
        return new Float32Array(maxSamples * 2).fill(1.0);
      },
    );
    expect(loaderCalls).toBe(1);
    expect(result.channels).toBe(2);
    // Unity-capped pan: no sample exceeds 1.0 even at hard pan -1 / +1.
    let peak = 0;
    for (let i = 0; i < result.pcm.length; i++) peak = Math.max(peak, Math.abs(result.pcm[i]!));
    expect(peak).toBeLessThanOrEqual(1.0001);
    // First sample of hit 1 (srcStartS > 0) is smoothly micro-faded in (< 0.5), middle is ~1.0, last sample is micro-faded out (< 0.5).
    expect(result.pcm[0]!).toBeLessThan(0.5);
    expect(result.pcm[500 * 2]!).toBeCloseTo(1.0, 2);
    expect(result.pcm[500 * 2 + 1]!).toBeCloseTo(0.0, 2); // hard left pan -> right channel is silent
    const endFrame = Math.round(0.05 * RATE) - 1;
    expect(result.pcm[endFrame * 2]!).toBeLessThan(0.5);
  });
});

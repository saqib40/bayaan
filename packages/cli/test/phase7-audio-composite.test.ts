import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { measureAudioLoudness } from '../src/analysis/inspect-qa.js';
import { buildAudio } from '../src/commands/audio-build.js';
import {
  buildCompositeFilterGraph,
  compositeEdit,
  loadAndSnapEditBeats,
  parseLoudnorm,
} from '../src/commands/composite.js';
import { resolveEditGraph } from '../src/edit/schema.js';
import { detectMelt } from '../src/engines/detect.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { createExec } from '../src/ffmpeg/run.js';
import type { MediaTools } from '../src/media/tools.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function getTools(): Promise<MediaTools> {
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
  return { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: createExec() };
}

async function makeColorVideo(
  outPath: string,
  options: {
    color?: string;
    width?: number;
    height?: number;
    fps?: number;
    duration?: number;
    audioFilter?: string;
    withAudio?: boolean;
  } = {},
) {
  const tools = await getTools();
  const w = options.width ?? 160;
  const h = options.height ?? 90;
  const fps = options.fps ?? 25;
  const dur = options.duration ?? 2.0;
  const color = options.color ?? 'blue';
  const withAudio = options.withAudio ?? Boolean(options.audioFilter);
  const args = [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}:d=${dur}:r=${fps}`,
    ...(withAudio ? ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`] : []),
    ...(withAudio && options.audioFilter ? ['-af', options.audioFilter] : []),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ...(withAudio ? ['-c:a', 'aac', '-b:a', '192k', '-shortest'] : ['-an']),
    outPath,
  ];
  const res = await tools.exec(tools.ffmpeg, args);
  if (res.exitCode !== 0) throw new Error(`ffmpeg video fixture failed: ${res.stderr}`);
}

async function makeToneWav(outPath: string, duration = 4.0, audioFilter?: string) {
  const tools = await getTools();
  const res = await tools.exec(tools.ffmpeg, [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=48000:duration=${duration}`,
    ...(audioFilter ? ['-af', audioFilter] : []),
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
    outPath,
  ]);
  if (res.exitCode !== 0) throw new Error(`wav fixture failed: ${res.stderr}`);
}

async function firstNonZeroSampleIndex(wavPath: string, tempDir: string, threshold = 1e-4): Promise<number> {
  const tools = await getTools();
  const raw = path.join(tempDir, `sfx-${Date.now()}-${Math.random().toString(16).slice(2)}.f32`);
  const res = await tools.exec(tools.ffmpeg, [
    '-v', 'error', '-nostdin', '-y',
    '-i', wavPath,
    '-ac', '1', '-ar', '48000', '-f', 'f32le', raw,
  ]);
  if (res.exitCode !== 0) throw new Error(`decode wav failed: ${res.stderr}`);
  const buf = await readFile(raw);
  const samples = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) > threshold) return i;
  }
  return -1;
}

describe('Phase 7 — audio build --edit --snap-beats parity with composite (bayaan-f5s.1)', () => {
  it('snaps score sections and SFX cue samples to the exact same frame-quantized beats as compositeEdit', async () => {
    const dir = await makeTempDir('bayaan-p7-audio-snap-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });

    // Create source clips with ample headroom (3.0s each) so cuts can snap earlier or later safely.
    await makeColorVideo(path.join(dir, 'media', 'shot1.mp4'), { color: 'red', duration: 3.0, fps: 25 });
    await makeColorVideo(path.join(dir, 'media', 'shot2.mp4'), { color: 'green', duration: 3.0, fps: 25 });
    await makeColorVideo(path.join(dir, 'media', 'shot3.mp4'), { color: 'blue', duration: 3.0, fps: 25 });
    await makeToneWav(path.join(dir, 'media', 'bed.wav'), 5.0);

    // Cuts at 1.40s (act2) and 2.80s (act3) @ 25fps (frames 35 and 70).
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'act1', src: 'media/shot1.mp4', durationS: 1.4 },
          { id: 'act2', src: 'media/shot2.mp4', durationS: 1.4 },
          { id: 'act3', src: 'media/shot3.mp4', durationS: 1.2 },
        ],
      }),
      'utf8',
    );

    // Strong beats at 1.21s (-> quantized to 1.20s = frame 30) and 2.97s (-> quantized to 2.96s = frame 74).
    // Include a weaker beat closer to 1.40s (1.35s, strength 0.2) to prove strength preference matches composite.
    await writeFile(
      path.join(dir, '.bayaan', 'beats.json'),
      JSON.stringify({
        beats: [
          { time: 1.21, strength: 0.94 },
          { time: 1.35, strength: 0.2 },
          { time: 2.97, strength: 0.89 },
        ],
      }),
      'utf8',
    );

    await writeFile(
      path.join(dir, '.bayaan', 'audio.json'),
      JSON.stringify({
        music: {
          src: 'media/bed.wav',
          sections: [
            { act: 'act1', srcStart: 0, gain: 0.5 },
            { act: 'act2', srcStart: 1.4, gain: 0.7 },
            { act: 'act3', srcStart: 2.8, gain: 0.6 },
          ],
        },
        sfx: [{ type: 'sub_hit', at: 'act2.start', gain: 0.8 }],
      }),
      'utf8',
    );

    // 1. Unsnapped build: act2 starts at 1.40s (frame 35 -> sample 67200).
    const unsnappedAudio = await buildAudio('.bayaan/audio.json', dir, { edit: '.bayaan/edit.json' });
    expect(unsnappedAudio.snappedCuts).toBeUndefined();
    expect(unsnappedAudio.sections[1]!.startSample).toBe(Math.round((35 / 25) * 48000));
    const unsnappedSfxStart = await firstNonZeroSampleIndex(path.join(dir, unsnappedAudio.files.sfx), dir);
    expect(unsnappedSfxStart).toBe(Math.round((35 / 25) * 48000));

    // 2. Beat-snapped audio build AND beat-snapped composite must emit IDENTICAL snappedCuts!
    const snappedAudio = await buildAudio('.bayaan/audio.json', dir, {
      edit: '.bayaan/edit.json',
      snapBeats: '.bayaan/beats.json',
      snapTolerance: '0.35',
    });
    const snappedComposite = await compositeEdit(
      {
        project: dir,
        edit: '.bayaan/edit.json',
        engine: 'ffmpeg',
        snapBeats: '.bayaan/beats.json',
        snapTolerance: '0.35',
        out: 'out-snapped.mp4',
      },
      { cwd: dir },
    );

    expect(snappedAudio.snappedCuts).toEqual(snappedComposite.snappedCuts);
    expect(snappedAudio.snappedCuts).toHaveLength(2);
    expect(snappedAudio.snappedCuts![0]).toMatchObject({
      clipId: 'act2',
      originalS: 1.4,
      snappedS: 1.2,
      deltaS: -0.2,
      beatStrength: 0.94,
    });
    expect(snappedAudio.snappedCuts![1]).toMatchObject({
      clipId: 'act3',
      originalS: 2.8,
      snappedS: 2.96,
      deltaS: 0.16,
      beatStrength: 0.89,
    });

    // Score sections and SFX stem samples must land on exact snapped frame 30 (1.20s = sample 57600) & frame 74 (2.96s = sample 142080).
    expect(snappedAudio.sections[1]!.startSample).toBe(Math.round((30 / 25) * 48000));
    expect(snappedAudio.sections[2]!.startSample).toBe(Math.round((74 / 25) * 48000));
    const snappedSfxStart = await firstNonZeroSampleIndex(path.join(dir, snappedAudio.files.sfx), dir);
    expect(snappedSfxStart).toBe(Math.round((30 / 25) * 48000));
    expect(snappedSfxStart).not.toBe(unsnappedSfxStart);

    // 3. Implicit .bayaan/edit.json fallback (no --edit flag, no src/timeline.ts) also supports --snap-beats.
    const autoSnapped = await buildAudio('.bayaan/audio.json', dir, {
      snapBeats: '.bayaan/beats.json',
      snapTolerance: 0.35,
    });
    expect(autoSnapped.snappedCuts).toEqual(snappedComposite.snappedCuts);
  });

  it('respects clip source EOF bounds identically in audio build --snap-beats and composite --snap-beats', async () => {
    const dir = await makeTempDir('bayaan-p7-eof-snap-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });

    // shot1 is ONLY 1.2s long — so snapping act2 cut forward from 1.2s to 1.4s would overflow shot1 EOF!
    await makeColorVideo(path.join(dir, 'media', 'shot1.mp4'), { duration: 1.2, fps: 25 });
    await makeColorVideo(path.join(dir, 'media', 'shot2.mp4'), { duration: 2.5, fps: 25 });
    await makeToneWav(path.join(dir, 'media', 'bed.wav'), 3.0);

    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'act1', src: 'media/shot1.mp4', durationS: 1.2 },
          { id: 'act2', src: 'media/shot2.mp4', durationS: 1.2 },
        ],
      }),
      'utf8',
    );
    await writeFile(
      path.join(dir, '.bayaan', 'beats.json'),
      JSON.stringify({ beats: [{ time: 1.4, strength: 0.95 }] }),
      'utf8',
    );
    await writeFile(
      path.join(dir, '.bayaan', 'audio.json'),
      JSON.stringify({
        sfx: [{ type: 'ui_pop', at: 'act2.start', gain: 0.5 }],
      }),
      'utf8',
    );

    const audio = await buildAudio('.bayaan/audio.json', dir, {
      edit: '.bayaan/edit.json',
      snapBeats: '.bayaan/beats.json',
    });
    const comp = await compositeEdit(
      { project: dir, engine: 'ffmpeg', snapBeats: '.bayaan/beats.json', out: 'out.mp4' },
      { cwd: dir },
    );

    // Both skip the snap because shot1 is 1.2s and cannot stretch to 1.4s.
    expect(audio.snappedCuts).toEqual([]);
    expect(comp.snappedCuts).toEqual([]);
  });

  it('rejects --snap-beats when using Remotion src/timeline.ts without --edit', async () => {
    const dir = await makeTempDir('bayaan-p7-remotion-snap-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(
      path.join(dir, 'src', 'timeline.ts'),
      `export const FPS = 25;
export const DURATION_IN_FRAMES = 50;
export const scenes = [
  { id: "act1", from: 0, durationInFrames: 25 },
  { id: "act2", from: 25, durationInFrames: 25 },
] as const;
`,
      'utf8',
    );
    await writeFile(
      path.join(dir, '.bayaan', 'audio.json'),
      JSON.stringify({ sfx: [{ type: 'tick', at: 'act2.start' }] }),
      'utf8',
    );
    await writeFile(path.join(dir, '.bayaan', 'beats.json'), JSON.stringify({ beats: [{ time: 1.0, strength: 0.9 }] }), 'utf8');

    await expect(
      buildAudio('.bayaan/audio.json', dir, { snapBeats: '.bayaan/beats.json' }),
    ).rejects.toThrow(/--snap-beats requires.*--edit/i);
  });

  it('throws clear BayaanError on missing or malformed --snap-beats file and invalid --snap-tolerance', async () => {
    const dir = await makeTempDir('bayaan-p7-snap-err-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await makeColorVideo(path.join(dir, 'media', 'shot1.mp4'), { duration: 1.5, fps: 25 });
    await makeColorVideo(path.join(dir, 'media', 'shot2.mp4'), { duration: 1.5, fps: 25 });
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'act1', src: 'media/shot1.mp4', durationS: 1.0 },
          { id: 'act2', src: 'media/shot2.mp4', durationS: 1.0 },
        ],
      }),
      'utf8',
    );
    await writeFile(
      path.join(dir, '.bayaan', 'audio.json'),
      JSON.stringify({ sfx: [{ type: 'tick', at: 'act2.start' }] }),
      'utf8',
    );
    await writeFile(path.join(dir, '.bayaan', 'bad-beats.json'), '{not-valid-json', 'utf8');

    await expect(
      buildAudio('.bayaan/audio.json', dir, { edit: '.bayaan/edit.json', snapBeats: '.bayaan/missing.json' }),
    ).rejects.toThrow(/Beats file not found for --snap-beats/i);

    await expect(
      buildAudio('.bayaan/audio.json', dir, { edit: '.bayaan/edit.json', snapBeats: '.bayaan/bad-beats.json' }),
    ).rejects.toThrow(/Could not parse --snap-beats JSON/i);

    const resolved = await resolveEditGraph(
      JSON.parse(await readFile(path.join(dir, '.bayaan', 'edit.json'), 'utf8')),
      dir,
    );
    await expect(
      loadAndSnapEditBeats(resolved, {
        beatsFile: '.bayaan/bad-beats.json',
        tolerance: '0',
        projectDir: dir,
        cwd: dir,
      }),
    ).rejects.toThrow(/--snap-tolerance must be a number in \(0, 5\]/i);
  });
});

describe('Phase 7 — composite --loudnorm embedded & master audio normalization (bayaan-f5s.1)', () => {
  it('parses --loudnorm option values and rejects out-of-range or non-numeric inputs', () => {
    expect(parseLoudnorm(undefined)).toBeUndefined();
    expect(parseLoudnorm(false)).toBeUndefined();
    expect(parseLoudnorm(true)).toBe(-14);
    expect(parseLoudnorm('')).toBe(-14);
    expect(parseLoudnorm('-14')).toBe(-14);
    expect(parseLoudnorm('-16.5')).toBe(-16.5);
    expect(parseLoudnorm(-30)).toBe(-30);
    expect(parseLoudnorm(-5)).toBe(-5);

    expect(() => parseLoudnorm(5)).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
    expect(() => parseLoudnorm('5')).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
    expect(() => parseLoudnorm('-31')).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
    expect(() => parseLoudnorm('-4.9')).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
    expect(() => parseLoudnorm('abc')).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
    expect(() => parseLoudnorm(Number.NaN)).toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);
  });

  it('appends loudnorm=I=...:TP=-1.5:LRA=11,aresample=48000 and atrim duration lock in buildCompositeFilterGraph for clip and master audio', async () => {
    const dir = await makeTempDir('bayaan-p7-graph-');
    const singleEdit = await resolveEditGraph(
      {
        width: 160,
        height: 90,
        fps: 25,
        clips: [{ id: 'c1', src: 'c1.mp4', durationS: 2.0 }],
      },
      dir,
    );
    const singleNoLn = buildCompositeFilterGraph(singleEdit, { hasXfade: true, clipHasAudio: [true] });
    expect(singleNoLn.filterComplex).not.toContain('loudnorm');
    expect(singleNoLn.audioOutPad).toBe('[a0]');

    const singleLn = buildCompositeFilterGraph(singleEdit, {
      hasXfade: true,
      clipHasAudio: [true],
      loudnormTargetLufs: -14,
    });
    expect(singleLn.filterComplex).toContain(
      '[a0]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:2,asetpts=PTS-STARTPTS[aout]',
    );
    expect(singleLn.audioOutPad).toBe('[aout]');

    const multiEdit = await resolveEditGraph(
      {
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'c1', src: 'c1.mp4', durationS: 1.5 },
          { id: 'c2', src: 'c2.mp4', durationS: 1.5, transitionIn: { type: 'dissolve', durationS: 0.4 } },
        ],
      },
      dir,
    );
    const multiLn = buildCompositeFilterGraph(multiEdit, {
      hasXfade: true,
      clipHasAudio: [true, true],
      loudnormTargetLufs: -16,
    });
    expect(multiLn.filterComplex).toContain(
      '[aout_pre];[aout_pre]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:2.6,asetpts=PTS-STARTPTS[aout]',
    );
    expect(multiLn.audioOutPad).toBe('[aout]');

    const masterEdit = await resolveEditGraph(
      {
        width: 160,
        height: 90,
        fps: 25,
        clips: [{ id: 'c1', src: 'c1.mp4', durationS: 2.0 }],
        audio: { src: 'master.wav' },
      },
      dir,
    );
    const masterLn = buildCompositeFilterGraph(masterEdit, {
      hasXfade: true,
      clipHasAudio: [false],
      loudnormTargetLufs: -14,
    });
    expect(masterLn.filterComplex).toContain(
      '[aout_pre];[aout_pre]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:2,asetpts=PTS-STARTPTS[aout]',
    );
    expect(masterLn.audioOutPad).toBe('[aout]');
  });

  it('normalizes quiet ~-24 LUFS embedded clip audio to [-16, -12] LUFS with zero loudness warnings (ffmpeg & melt)', async () => {
    const dir = await makeTempDir('bayaan-p7-loudnorm-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    const tools = await getTools();

    // Create a 3.0s quiet video (~-24 LUFS). Using steady pink-ish / 440Hz tone at -3dB on default 0.125 sine gives ~-24 LUFS.
    const quietClip = path.join(dir, 'media', 'quiet.mp4');
    await makeColorVideo(quietClip, {
      color: 'navy',
      duration: 3.0,
      fps: 25,
      withAudio: true,
      audioFilter: 'volume=-3dB',
    });

    const inputLoudness = await measureAudioLoudness(tools, quietClip, 1);
    expect(inputLoudness.integratedLufs).not.toBeNull();
    expect(inputLoudness.integratedLufs!).toBeLessThan(-21);
    expect(inputLoudness.integratedLufs!).toBeGreaterThan(-28);

    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'c1', src: 'media/quiet.mp4', durationS: 1.5 },
          { id: 'c2', src: 'media/quiet.mp4', inS: 1.5, durationS: 1.5 },
        ],
      }),
      'utf8',
    );

    // Baseline without --loudnorm stays quiet (~-24 LUFS) and triggers inspect loudness warning.
    const rawComp = await compositeEdit(
      { project: dir, engine: 'ffmpeg', out: 'out-raw.mp4' },
      { cwd: dir },
    );
    expect(rawComp.loudnormTargetLufs).toBeUndefined();
    const rawLoudness = await measureAudioLoudness(tools, path.join(dir, 'out-raw.mp4'), 1);
    expect(rawLoudness.integratedLufs!).toBeLessThan(-21);
    expect(rawLoudness.warnings.some((w) => /LUFS/i.test(w))).toBe(true);

    // With --loudnorm -14 on FFmpeg backend: normalizes cleanly into [-16, -12] LUFS with zero LUFS/peak warnings!
    const normComp = await compositeEdit(
      { project: dir, engine: 'ffmpeg', loudnorm: '-14', out: 'out-norm.mp4' },
      { cwd: dir },
    );
    expect(normComp.ok).toBe(true);
    expect(normComp.loudnormTargetLufs).toBe(-14);
    const normLoudness = await measureAudioLoudness(tools, path.join(dir, 'out-norm.mp4'), 1);
    expect(normLoudness.integratedLufs).not.toBeNull();
    expect(normLoudness.integratedLufs!).toBeGreaterThanOrEqual(-16);
    expect(normLoudness.integratedLufs!).toBeLessThanOrEqual(-12);
    expect(normLoudness.truePeakDbfs!).toBeLessThanOrEqual(-1.0);
    expect(normLoudness.warnings.filter((w) => /LUFS|peak|clipping/i.test(w))).toEqual([]);

    const probeAudioDur = async (filePath: string) => {
      const res = await tools.exec(tools.ffprobe, [
        '-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=duration', '-of', 'default=nw=1:nk=1',
        filePath,
      ]);
      expect(res.exitCode, res.stderr).toBe(0);
      return Number(res.stdout.trim());
    };
    const normAudioDur = await probeAudioDur(path.join(dir, 'out-norm.mp4'));
    expect(Math.abs(normAudioDur - 3.0)).toBeLessThanOrEqual(0.05);

    // With boolean loudnorm: true (defaults to -14 LUFS) and master audio override.
    const quietWav = path.join(dir, 'media', 'quiet-master.wav');
    await makeToneWav(quietWav, 3.5, 'volume=-3dB');
    await writeFile(
      path.join(dir, '.bayaan', 'edit-master.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [{ id: 'c1', src: 'media/quiet.mp4', durationS: 3.0 }],
        audio: { src: 'media/quiet-master.wav' },
      }),
      'utf8',
    );
    const masterNorm = await compositeEdit(
      { project: dir, edit: '.bayaan/edit-master.json', engine: 'ffmpeg', loudnorm: true, out: 'out-master-norm.mp4' },
      { cwd: dir },
    );
    expect(masterNorm.loudnormTargetLufs).toBe(-14);
    const masterLoudness = await measureAudioLoudness(tools, path.join(dir, 'out-master-norm.mp4'), 1);
    expect(masterLoudness.integratedLufs!).toBeGreaterThanOrEqual(-16);
    expect(masterLoudness.integratedLufs!).toBeLessThanOrEqual(-12);
    const masterAudioDur = await probeAudioDur(path.join(dir, 'out-master-norm.mp4'));
    expect(Math.abs(masterAudioDur - 3.0)).toBeLessThanOrEqual(0.05);

    // If MLT (`melt`) is available on this host, verify identical -14 LUFS normalization via --engine melt too!
    const melt = await detectMelt();
    if (melt.found) {
      const meltNorm = await compositeEdit(
        { project: dir, engine: 'melt', loudnorm: '-14', out: 'out-melt-norm.mp4' },
        { cwd: dir },
      );
      expect(meltNorm.ok).toBe(true);
      expect(meltNorm.engine).toBe('melt');
      expect(meltNorm.loudnormTargetLufs).toBe(-14);
      const meltLoudness = await measureAudioLoudness(tools, path.join(dir, 'out-melt-norm.mp4'), 1);
      expect(meltLoudness.integratedLufs).not.toBeNull();
      expect(meltLoudness.integratedLufs!).toBeGreaterThanOrEqual(-16);
      expect(meltLoudness.integratedLufs!).toBeLessThanOrEqual(-12);
      expect(meltLoudness.truePeakDbfs!).toBeLessThanOrEqual(-1.0);
      const meltAudioDur = await probeAudioDur(path.join(dir, 'out-melt-norm.mp4'));
      expect(Math.abs(meltAudioDur - 3.0)).toBeLessThanOrEqual(0.05);
    }
  });

  it('rejects invalid --loudnorm values in compositeEdit and warns cleanly when composite has no audio', async () => {
    const dir = await makeTempDir('bayaan-p7-ln-err-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await makeColorVideo(path.join(dir, 'media', 'silent.mp4'), { duration: 1.0, fps: 25, withAudio: false });
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [{ id: 'c1', src: 'media/silent.mp4', durationS: 1.0 }],
      }),
      'utf8',
    );

    await expect(
      compositeEdit({ project: dir, loudnorm: '5', out: 'out.mp4' }, { cwd: dir }),
    ).rejects.toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);

    await expect(
      compositeEdit({ project: dir, loudnorm: 'abc', out: 'out.mp4' }, { cwd: dir }),
    ).rejects.toThrow(/--loudnorm must be a number between -30 and -5 LUFS/i);

    const silentResult = await compositeEdit(
      { project: dir, engine: 'ffmpeg', loudnorm: '-14', out: 'out-silent.mp4' },
      { cwd: dir },
    );
    expect(silentResult.hasAudio).toBe(false);
    expect(silentResult.loudnormTargetLufs).toBeUndefined();
    expect(silentResult.warnings.some((w) => /no audio stream; skipped loudness normalization/i.test(w))).toBe(true);
  });

  it('clamps FFmpeg clip video chains to exact integer frame counts on 30fps repeating-decimal beat-snapped cuts', async () => {
    const dir = await makeTempDir('bayaan-p7-30fps-exact-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await makeColorVideo(path.join(dir, 'media', 'a.mp4'), { duration: 3.0, fps: 30, color: '0x223344', withAudio: false });
    await makeColorVideo(path.join(dir, 'media', 'b.mp4'), { duration: 3.0, fps: 30, color: '0x443322', withAudio: false });
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 30,
        clips: [
          { id: 'c1', src: 'media/a.mp4', durationS: 1.9667 },
          { id: 'c2', src: 'media/b.mp4', durationS: 2.0333, speed: 1.25 },
        ],
      }),
      'utf8',
    );
    const out = await compositeEdit({ project: dir, engine: 'ffmpeg', out: 'out-30fps.mp4' }, { cwd: dir });
    expect(out.ok).toBe(true);
    const tools = await getTools();
    const probeRes = await tools.exec(tools.ffprobe, [
      '-v', 'error', '-count_frames', '-select_streams', 'v:0',
      '-show_entries', 'stream=nb_read_frames', '-of', 'default=nw=1:nk=1',
      path.join(dir, 'out-30fps.mp4'),
    ]);
    expect(Number(probeRes.stdout.trim())).toBe(120);
  });
});

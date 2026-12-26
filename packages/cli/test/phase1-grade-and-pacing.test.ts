import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeEditorialPacing } from '../src/analysis/inspect-qa.js';
import { searchSfx } from '../src/audio/search.js';
import { buildGradeFilterGraph, gradeResultSchema, gradeVideo, validateCubeLut } from '../src/commands/grade.js';
import { inspectVideo } from '../src/commands/inspect.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { exec } from '../src/ffmpeg/run.js';
import { probeMedia } from '../src/media/probe.js';
import { transcribeWithDeepgram, transcribeWithWhisperApi, transcribeWithWhisperCpp } from '../src/stt/adapters.js';
import { extractWhisperTokensToWords, mergeTranscriptsToTimeline, parseImportedTranscript } from '../src/stt/transcript.js';

const IDENTITY_CUBE = [
  '\uFEFF# Minimal 2x2x2 identity 3D LUT',
  'TITLE "Identity" # inline comment',
  'LUT_3D_INPUT_RANGE 0.0 1.0',
  'LUT_3D_SIZE 2',
  '0.0 0.0 0.0 # black',
  '1.0 0.0 0.0',
  '0.0 1.0 0.0',
  '1.0 1.0 0.0',
  '0.0 0.0 1.0',
  '1.0 0.0 1.0',
  '0.0 1.0 1.0',
  '1.0 1.0 1.0',
].join('\r\n');

const INVERT_RED_CUBE = [
  'LUT_3D_SIZE 2',
  '1.0 0.0 0.0',
  '0.0 0.0 0.0',
  '1.0 1.0 0.0',
  '0.0 1.0 0.0',
  '1.0 0.0 1.0',
  '0.0 0.0 1.0',
  '1.0 1.0 1.0',
  '0.0 1.0 1.0',
].join('\n');

async function sampleCenterRgb(ffmpeg: string, videoPath: string, tempDir: string): Promise<[number, number, number]> {
  const rawPath = path.join(tempDir, `px-${Date.now()}-${Math.random().toString(16).slice(2)}.rgb`);
  const res = await exec(ffmpeg, [
    '-v', 'error', '-y', '-i', videoPath, '-frames:v', '1', '-vf', 'format=rgb24,crop=1:1:80:45', '-f', 'rawvideo', rawPath,
  ]);
  if (res.exitCode !== 0) throw new Error(res.stderr);
  const buf = readFileSync(rawPath);
  rmSync(rawPath, { force: true });
  return [buf[0] ?? 0, buf[1] ?? 0, buf[2] ?? 0];
}

describe('bayaan grade — LUT validation, filter graph, and real FFmpeg render', () => {
  let root: string;
  let ffmpeg: string;
  let ffprobe: string;

  beforeAll(async () => {
    ffmpeg = (await resolveFfmpeg()).path;
    ffprobe = (await resolveFfprobe()).path;
    mkdirSync('.test-tmp', { recursive: true });
    root = mkdtempSync(path.resolve('.test-tmp/grade-'));
    writeFileSync(path.join(root, 'identity.cube'), IDENTITY_CUBE);
    writeFileSync(path.join(root, 'invert.cube'), INVERT_RED_CUBE);
    writeFileSync(path.join(root, 'not-a-lut.txt'), INVERT_RED_CUBE);

    const mkClip = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0xCC3333:s=160x90:r=24:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      path.join(root, 'clip.mp4'),
    ]);
    if (mkClip.exitCode !== 0) throw new Error(mkClip.stderr);

    // Odd-dimension clip with PCM audio in MKV container to exercise even-padding + audio transcode warning.
    // Generate 162x92 and crop in RGB so older bundled FFmpeg builds (whose lavfi color truncates odd yuv420p sizes) emit true 161x91.
    const mkOdd = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x33AA66:s=162x92:r=24:d=0.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
      '-vf', 'format=rgb24,crop=161:91:0:0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-c:a', 'pcm_s16le',
      path.join(root, 'odd.mkv'),
    ]);
    if (mkOdd.exitCode !== 0) throw new Error(mkOdd.stderr);
  });

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('validates and normalizes 3D .cube LUTs (BOM, inline comments, LUT_3D_INPUT_RANGE) and rejects malformed LUTs safely', () => {
    const ok = validateCubeLut(IDENTITY_CUBE, 'identity.cube');
    expect(ok.size).toBe(2);
    expect(ok.normalized).not.toContain('\r');
    expect(ok.normalized).toContain('DOMAIN_MIN 0 0 0');
    expect(ok.normalized).toContain('DOMAIN_MAX 1 1 1');
    expect(() => validateCubeLut('LUT_1D_SIZE 2\n0 0 0\n1 1 1\n', 'one-d.cube')).toThrow(/1D/i);
    expect(() => validateCubeLut('LUT_1D_SIZE 2\nLUT_3D_SIZE 2\n0 0 0\n', 'hybrid.cube')).toThrow(/1D/i);
    expect(() => validateCubeLut('LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n', 'dup.cube')).toThrow(/duplicate/i);
    expect(() => validateCubeLut('LUT_3D_SIZE 2\n0 0 0\n', 'short.cube')).toThrow(/expects 8 RGB entries, found 1/);
    expect(() => validateCubeLut('TITLE "Missing"\n0 0 0\n', 'no-size.cube')).toThrow(/Missing LUT_3D_SIZE/);
    // Error must not echo raw file contents (potential secret leak if user points --lut at another file).
    let errMsg = '';
    try {
      validateCubeLut('LUT_3D_SIZE 2\nSECRET_TOKEN_XYZ\n', 'bad.cube');
    } catch (e) {
      errMsg = (e as Error).message;
    }
    expect(errMsg).toContain('line 2');
    expect(errMsg).not.toContain('SECRET_TOKEN_XYZ');
  });

  it('builds a 16-bit gbrp16le LUT graph, bypasses lut3d at intensity 0, and places vignette before luma grain in YUV', () => {
    const blended = buildGradeFilterGraph({
      hasLut: true, intensity: 0.65, grain: 4, vignette: 0.3, contrast: 1.05, saturation: 1.1,
    });
    expect(blended.filterComplex).toContain('format=gbrp16le');
    expect(blended.filterComplex).toContain('lut3d=file=grade.cube:interp=tetrahedral');
    expect(blended.filterComplex).toContain("blend=all_expr='A*(1-0.65)+B*0.65'");
    expect(blended.filterComplex.indexOf('vignette=angle=')).toBeLessThan(blended.filterComplex.indexOf('noise=c0s=4'));
    expect(blended.requiredFilters).toEqual(expect.arrayContaining(['scale', 'lut3d', 'blend', 'vignette', 'eq', 'noise']));

    const bypassed = buildGradeFilterGraph({ hasLut: true, intensity: 0, grain: 0, vignette: 0, contrast: 1.05, saturation: 1 });
    expect(bypassed.requiredFilters).not.toContain('lut3d');
    expect(bypassed.requiredFilters).not.toContain('blend');
  });

  it('renders graded pixels, preserves BT.709 tags, handles odd dimensions + PCM audio, and works via CLI', async () => {
    await expect(gradeVideo('clip.mp4', { out: 'out.mp4' }, { cwd: root })).rejects.toThrow(/at least one grading option/i);
    await expect(gradeVideo('clip.mp4', { out: 'clip.mp4', grain: '4' }, { cwd: root })).rejects.toThrow(/different path/i);
    await expect(gradeVideo('clip.mp4', { out: 'out.mp4', lut: 'not-a-lut.txt' }, { cwd: root })).rejects.toThrow(/\.cube/i);
    await expect(gradeVideo('clip.mp4', { out: 'out.mp4', grain: '   ' }, { cwd: root })).rejects.toThrow(/number between 0 and 30/i);
    await expect(gradeVideo('clip.mp4', { out: '../escape.mp4', grain: '2' }, { cwd: root })).rejects.toThrow();
    await expect(gradeVideo('clip.mp4', { out: '.', grain: '2' }, { cwd: root })).rejects.toThrow(/file path/i);

    const beforeRgb = await sampleCenterRgb(ffmpeg, path.join(root, 'clip.mp4'), root);
    const graded = await gradeVideo('clip.mp4', {
      out: 'graded.mp4',
      lut: 'invert.cube',
      intensity: '1',
    }, { cwd: root });

    expect(graded.ok).toBe(true);
    expect(graded.width).toBe(160);
    expect(graded.height).toBe(90);
    const afterRgb = await sampleCenterRgb(ffmpeg, path.join(root, 'graded.mp4'), root);
    // Red channel was high (~204) and inverted by invert.cube to low (~51).
    expect(beforeRgb[0]).toBeGreaterThan(150);
    expect(afterRgb[0]).toBeLessThan(100);

    // Verify BT.709 color tags and preserved AAC audio stream.
    const probeJson = await exec(ffprobe, [
      '-v', 'error', '-show_streams', '-of', 'json', path.join(root, 'graded.mp4'),
    ]);
    const streams = (JSON.parse(probeJson.stdout) as { streams: Record<string, unknown>[] }).streams;
    const videoStream = streams.find((s) => s.codec_type === 'video');
    expect(videoStream?.color_space).toBe('bt709');
    expect(videoStream?.color_primaries).toBe('bt709');
    expect(videoStream?.color_transfer).toBe('bt709');

    // Odd-dimension + PCM audio input pads cleanly to even dimensions and transcodes audio to AAC with warning.
    const oddResult = await gradeVideo('odd.mkv', { out: 'odd-graded.mp4', contrast: '1.05' }, { cwd: root });
    expect(oddResult.width).toBe(162);
    expect(oddResult.height).toBe(92);
    expect(oddResult.warnings.some((w) => /transcod/i.test(w))).toBe(true);
    const oddInfo = await probeMedia({ ffmpeg, ffprobe, exec }, path.join(root, 'odd-graded.mp4'));
    expect(oddInfo.audioStreams[0]?.codec).toBe('aac');

    // Real CLI smoke test.
    const cli = path.resolve('dist/cli.js');
    const cliRun = await exec(process.execPath, [
      cli, 'grade', 'clip.mp4', '--out', 'cli-graded.mp4', '--grain', '2', '--vignette', '0.2', '--json',
    ], { cwd: root });
    expect(cliRun.exitCode, cliRun.stderr).toBe(0);
    expect(gradeResultSchema.parse(JSON.parse(cliRun.stdout)).ok).toBe(true);
  });
});

describe('word-level timestamps across STT adapters and transcript merging', () => {
  it('stitches whisper-cli -ojf BPE tokens, decodes UTF-8 byte-fallback tokens, and keeps punctuation tight', () => {
    const words = extractWhisperTokensToWords([
      { text: '[_BEG_]', offsets: { from: 0, to: 0 } },
      { text: ' Caf', offsets: { from: 100, to: 250 } },
      { text: '<|0xC3|>', offsets: { from: 250, to: 300 } },
      { text: '<|0xA9|>', offsets: { from: 300, to: 350 } },
      { text: ',', offsets: { from: 900, to: 950 } }, // punctuation emitted late should not stretch Café's end!
      { text: ' दुनिया', offsets: { from: 400, to: 400 } },
      { text: '[_TT_50]', offsets: { from: 500, to: 500 } },
      { text: ' two words', offsets: { from: 600, to: 1000 } },
    ], 0, 1.0);
    expect(words).toHaveLength(4);
    expect(words[0]).toEqual({ word: 'Café,', start: 0.1, end: 0.35 });
    expect(words[1]?.word).toBe('दुनिया');
    expect(words[1]!.end).toBeGreaterThan(words[1]!.start);
    expect(words[2]?.word).toBe('two');
    expect(words[3]?.word).toBe('words');
    expect(words[2]!.end).toBeLessThanOrEqual(words[3]!.start);
  });

  it('passes -ojf to whisper-cli when wordTimestamps is enabled and parses words from JSON', async () => {
    const tempDir = mkdtempSync(path.resolve('.test-tmp/stt-'));
    try {
      let seenArgs: readonly string[] = [];
      const transcript = await transcribeWithWhisperCpp({
        source: 'clip.mp4',
        audioPath: path.join(tempDir, 'audio.wav'),
        tempDir,
        env: {},
        wordTimestamps: true,
        whisperPath: 'whisper-cli',
        whisperModel: 'ggml-base.bin',
        exec: async (_bin, args) => {
          seenArgs = args;
          const outPrefix = args[args.indexOf('-of') + 1]!;
          writeFileSync(`${outPrefix}.json`, JSON.stringify({
            result: { language: 'en' },
            transcription: [{
              offsets: { from: 0, to: 1200 },
              text: ' Check this out',
              tokens: [
                { text: ' Check', offsets: { from: 0, to: 400 } },
                { text: ' this', offsets: { from: 400, to: 750 } },
                { text: ' out', offsets: { from: 750, to: 1150 } },
              ],
            }],
          }));
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      expect(seenArgs).toContain('-ojf');
      expect(transcript.segments[0]?.words).toEqual([
        { word: 'Check', start: 0, end: 0.4 },
        { word: 'this', start: 0.4, end: 0.75 },
        { word: 'out', start: 0.75, end: 1.15 },
      ]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('partitions multi-segment OpenAI words without boundary duplicates, matches WAV MIME, and shifts words on merge', async () => {
    const tempDir = mkdtempSync(path.resolve('.test-tmp/stt-api-'));
    try {
      const wavPath = path.join(tempDir, 'audio.wav');
      writeFileSync(wavPath, 'RIFF-fake-wav');
      let capturedForm: FormData | undefined;
      const openai = await transcribeWithWhisperApi({
        source: 'a.mp4',
        audioPath: wavPath,
        tempDir,
        env: { OPENAI_API_KEY: 'sk-test' },
        wordTimestamps: true,
        exec,
        fetchFn: async (_url, init) => {
          capturedForm = init?.body as FormData;
          return new Response(JSON.stringify({
            language: 'en',
            segments: [
              { start: 0.0, end: 1.0, text: 'Fast cut' },
              { start: 1.0, end: 2.0, text: 'next beat' },
            ],
            words: [
              { word: 'Fast', start: 0.1, end: 0.45 },
              { word: 'cut', start: 0.5, end: 1.0 },
              { word: 'next', start: 1.0, end: 1.45 },
              { word: 'beat', start: 1.5, end: 1.95 },
            ],
          }), { status: 200 });
        },
      }, 'openai');
      expect(capturedForm?.getAll('timestamp_granularities[]')).toEqual(['segment', 'word']);
      const uploaded = capturedForm?.get('file') as File;
      expect(uploaded.name).toBe('audio.wav');
      expect(uploaded.type).toBe('audio/wav');
      // Each boundary word belongs to exactly one segment — zero duplication!
      expect(openai.segments[0]?.words.map((w) => w.word)).toEqual(['Fast', 'cut']);
      expect(openai.segments[1]?.words.map((w) => w.word)).toEqual(['next', 'beat']);

      const dg = await transcribeWithDeepgram({
        source: 'b.mp4',
        audioPath: wavPath,
        tempDir,
        env: { DEEPGRAM_API_KEY: 'dg-test' },
        exec,
        fetchFn: async (_url, init) => {
          const headers = init?.headers as Record<string, string>;
          expect(headers['Content-Type']).toBe('audio/wav');
          return new Response(JSON.stringify({
            results: {
              channels: [{ detected_language: 'en' }],
              utterances: [{
                start: 1.0, end: 2.0, speaker: 0, transcript: 'Run now!',
                words: [
                  { word: 'run', punctuated_word: 'Run', start: 1.0, end: 1.4 },
                  { word: 'now', punctuated_word: 'now!', start: 1.5, end: 1.95 },
                ],
              }],
            },
          }), { status: 200 });
        },
      });
      expect(dg.segments[0]?.words).toEqual([
        { word: 'Run', start: 1, end: 1.4 },
        { word: 'now!', start: 1.5, end: 1.95 },
      ]);

      const merged = mergeTranscriptsToTimeline('a.mp4', [
        { track: 'a', offsetSeconds: 0, transcript: openai },
        { track: 'b', offsetSeconds: 10, transcript: dg },
      ]);
      expect(merged.segments[2]?.words).toEqual([
        { word: 'Run', start: 11, end: 11.4 },
        { word: 'now!', start: 11.5, end: 11.95 },
      ]);

      const imported = parseImportedTranscript(JSON.stringify({
        language: 'en',
        segments: [{ start: 0, end: 1, text: 'Hi', words: [{ word: 'Hi', start: 0.1, end: 0.5 }] }],
      }), 'in.json', 'in.mp4');
      expect(imported.segments[0]?.words).toEqual([{ word: 'Hi', start: 0.1, end: 0.5 }]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('SFX search and editorial pacing QC', () => {
  it('queries Openverse with category=sound_effect, tolerates category: null, and filters restrictive licenses', async () => {
    let seenUrl = '';
    const result = await searchSfx('whoosh', 5, async (input) => {
      seenUrl = String(input);
      return new Response(JSON.stringify({
        results: [
          {
            title: 'Fast Air Whoosh',
            creator: 'SoundGuy',
            category: 'sound_effect',
            license: 'cc0',
            foreign_landing_url: 'https://freesound.org/s/1',
            duration: 1200,
          },
          {
            title: 'Freesound Null Category',
            creator: 'FieldRec',
            category: null,
            license: 'by',
            license_version: '4.0',
            foreign_landing_url: 'https://freesound.org/s/4',
            duration: 850,
          },
          {
            title: 'Music Track Misclassified',
            creator: 'Band',
            category: 'music',
            license: 'cc0',
            foreign_landing_url: 'https://freesound.org/s/2',
          },
          {
            title: 'NC Sound',
            creator: 'Locked',
            category: 'sound_effect',
            license: 'by-nc',
            foreign_landing_url: 'https://freesound.org/s/3',
          },
        ],
      }), { status: 200 });
    });
    expect(seenUrl).toContain('category=sound_effect');
    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({ title: 'Fast Air Whoosh', license: 'CC0', durationSeconds: 1.2 });
    expect(result.results[1]).toMatchObject({ title: 'Freesound Null Category', license: 'CC-BY', durationSeconds: 0.85 });
  });

  it('handles 100%-silent tracks, null audio dynamics, clipped sub-ranges, and real inspectVideo() end-to-end', async () => {
    // 100% silent audio track (peak: null)
    const allSilent = analyzeEditorialPacing({
      dynamics: { peak: null, swells: [], silences: [] },
      motion: { sampleFps: 4, meanMotion: 5, activeRange: { from: 0, to: 10, duration: 10 }, deadRanges: [] },
      range: { from: 0, to: 10 },
    });
    expect(allSilent.leadingSilentSeconds).toBe(10);
    expect(allSilent.trailingSilentSeconds).toBe(10);
    expect(allSilent.warnings.some((w) => /completely silent/i.test(w))).toBe(true);

    // Audio not measured (--no-audio-qc or no audio stream) -> null rather than misleading 0
    const noAudio = analyzeEditorialPacing({
      dynamics: null,
      motion: { sampleFps: 4, meanMotion: 5, activeRange: { from: 0, to: 10, duration: 10 }, deadRanges: [] },
      range: { from: 0, to: 10 },
    });
    expect(noAudio.leadingSilentSeconds).toBeNull();
    expect(noAudio.trailingSilentSeconds).toBeNull();

    // Real inspectVideo() integration test: 6s moving testsrc video with 2.4s leading silence + 1.4s tone + 2.2s trailing silence.
    const ffmpeg = (await resolveFfmpeg()).path;
    const tempDir = mkdtempSync(path.resolve('.test-tmp/inspect-pacing-'));
    try {
      const videoPath = path.join(tempDir, 'padded.mp4');
      const mk = await exec(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=6',
        '-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,2.4\\,3.8)\\,0.4*sin(2*PI*440*t)\\,0):s=48000:d=6',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        videoPath,
      ]);
      if (mk.exitCode !== 0) throw new Error(mk.stderr);

      const inspected = await inspectVideo('padded.mp4', { tiles: '6', columns: '3' }, { cwd: tempDir });
      expect(inspected.editorial).toBeDefined();
      expect(inspected.editorial!.leadingSilentSeconds).toBeGreaterThanOrEqual(2.0);
      expect(inspected.editorial!.trailingSilentSeconds).toBeGreaterThanOrEqual(1.5);
      expect(inspected.warnings.some((w) => w.includes('Weak hook / leading silence'))).toBe(true);
      expect(inspected.warnings.some((w) => w.includes('Trailing silent hold'))).toBe(true);
      const savedMeta = JSON.parse(readFileSync(path.join(tempDir, inspected.metaFile), 'utf8')) as {
        editorial?: { leadingSilentSeconds: number | null };
      };
      expect(savedMeta.editorial?.leadingSilentSeconds).toBeGreaterThanOrEqual(2.0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

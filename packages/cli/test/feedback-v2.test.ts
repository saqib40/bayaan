import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeAudioDynamics,
  analyzeCutAudioAlignment,
  analyzeVideo,
  buildLyricsTimeline,
  createOutput,
  detectEdgeSeams,
  exec,
  inspectVideo,
  metaFileSchema,
  parseCropDetect,
  parseEbur128Summary,
  parseSubtitles,
  resolveFfmpeg,
  scaffoldProject,
  summarizeMotionSamples,
  zoom,
  zoomMetaSchema,
} from '../src/index.js';
import { resolveReferenceVideo } from '../src/diff/reference.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = createOutput({ json: true });

let workDir: string;
let letterboxClip: string;
let fullFrameClip: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'feedback-v2-'));
  letterboxClip = path.join(workDir, 'letterbox.mp4');
  fullFrameClip = path.join(workDir, 'full.mp4');

  const ffmpeg = await resolveFfmpeg();
  // 360x640 vertical clip with 69% black bars (content only in 360x200 at y=220).
  // Moderate color shift (#335577 -> #99bb77 at t=1.2s) scores <0.3 full-frame due to black bars, >0.3 inside crop.
  const lb = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x335577:s=360x200:r=25:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=0x99bb77:s=360x200:r=25:d=1.8',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,pad=360:640:0:220:black,format=yuv420p',
    '-c:v', 'mpeg4', '-q:v', '4',
    letterboxClip,
  ]);
  if (lb.exitCode !== 0) throw new Error(`letterbox setup failed: ${lb.stderr}`);

  const full = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:d=3',
    '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
    fullFrameClip,
  ]);
  if (full.exitCode !== 0) throw new Error(`full-frame setup failed: ${full.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('letterbox auto-crop', () => {
  it('ignores tiny dark fade boxes, interior cards, and returns null for full-frame videos', () => {
    const full = parseCropDetect('[Parsed_cropdetect] crop=720:1240:0:20\n', 720, 1280);
    expect(full).toBeNull();

    const interiorCard = parseCropDetect('[Parsed_cropdetect] crop=80:60:120:60\n', 320, 180);
    expect(interiorCard).toBeNull();

    const tinyAndReal = parseCropDetect(
      '[Parsed_cropdetect] crop=16:16:0:0\n[Parsed_cropdetect] crop=720:540:0:370\n[Parsed_cropdetect] crop=720:540:0:370\n',
      720,
      1280,
    );
    expect(tinyAndReal).toEqual({ width: 720, height: 540, x: 0, y: 370 });
  });

  it('detects active crop box on a letterboxed vertical video and finds cuts at default threshold', async () => {
    const project = path.join(workDir, 'lb-proj');
    mkdirSync(project, { recursive: true });
    const res = await analyzeVideo(letterboxClip, {}, { cwd: project });

    expect(res.crop).not.toBeNull();
    expect(res.crop!.height).toBeLessThan(300);
    expect(res.crop!.y).toBeGreaterThan(150);
    expect(res.counts.cuts).toBeGreaterThanOrEqual(1);

    const meta = metaFileSchema.parse(JSON.parse(readFileSync(path.join(project, res.files.meta), 'utf8')));
    expect(meta.crop).toEqual(res.crop);
  }, 30_000);
});

describe('zoom grid coordinates', () => {
  it('writes grid layout and 1-based row/col for every frame in meta.json', async () => {
    const project = path.join(workDir, 'zoom-proj');
    mkdirSync(project, { recursive: true });
    const res = await zoom(fullFrameClip, { from: '0', to: '1', fps: '10' }, quiet, { cwd: project });

    expect(res.grid).toEqual({ cols: 4, rows: 3, thumbWidth: expect.any(Number) });
    const meta = zoomMetaSchema.parse(JSON.parse(readFileSync(res.files.meta, 'utf8')));
    expect(meta.grid).toEqual(res.grid);
    expect(meta.frames[0]).toMatchObject({ index: 0, row: 1, col: 1 });
    expect(meta.frames[4]).toMatchObject({ index: 4, row: 2, col: 1 });
  }, 30_000);
});

describe('bayaan inspect', () => {
  it('renders a sheet + meta map and rejects URLs and escaping --out paths', async () => {
    const project = path.join(workDir, 'inspect-proj');
    mkdirSync(project, { recursive: true });

    await expect(inspectVideo('https://example.com/a.mp4', {}, { cwd: project })).rejects.toThrow(/local video files/i);
    await expect(inspectVideo(fullFrameClip, { out: '../outside.jpg' }, { cwd: project })).rejects.toThrow(/inside the project/);

    const res = await inspectVideo(fullFrameClip, { fps: '2', columns: '3' }, { cwd: project });
    expect(res.sheet).toBe('.bayaan/inspect/full.jpg');
    expect(res.metaFile).toBe('.bayaan/inspect/full.meta.json');
    expect(res.crop).toBeNull();
    expect(res.grid).toMatchObject({ cols: 3, rows: 2, tiles: 6 });
    expect(res.tiles).toHaveLength(6);
    expect(res.tiles[3]).toMatchObject({ index: 3, row: 2, col: 1 });
    expect(existsSync(path.join(project, res.sheet))).toBe(true);
    expect(existsSync(path.join(project, res.metaFile))).toBe(true);

    const lb = await inspectVideo(letterboxClip, { tiles: '4' }, { cwd: project });
    expect(lb.crop).not.toBeNull();
    expect(lb.motion.meanMotion).toBeLessThan(2);
    expect(lb.warnings.some((w) => /Frozen\/static/i.test(w))).toBe(true);
  }, 30_000);

  it('flags completely frozen clips and baked thin pillarbox borders in inspect', async () => {
    const project = path.join(workDir, 'inspect-qa-proj');
    mkdirSync(project, { recursive: true });
    const frozenClip = path.join(workDir, 'frozen-seam.mp4');
    const ffmpeg = await resolveFfmpeg();
    // Static gray frame with 6px black left & right pillarbox bars (below cropdetect 15% macro threshold, caught by edgeSeams)
    const r = await exec(ffmpeg.path, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x808080:s=188x120:r=25:d=1.5',
      '-vf', 'pad=200:120:6:0:black,format=yuv420p',
      '-c:v', 'mpeg4', '-q:v', '2',
      frozenClip,
    ]);
    if (r.exitCode !== 0) throw new Error(`frozen setup failed: ${r.stderr}`);

    const res = await inspectVideo(frozenClip, { tiles: '4' }, { cwd: project });
    expect(res.motion.activeRange).toBeNull();
    expect(res.motion.deadRanges.length).toBeGreaterThanOrEqual(1);
    expect(res.edgeSeams.some((s) => s.edge === 'left' && s.kind === 'dark-border')).toBe(true);
    expect(res.edgeSeams.some((s) => s.edge === 'right' && s.kind === 'dark-border')).toBe(true);
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
  }, 30_000);
});

describe('inspect QA and audio dynamics helpers', () => {
  it('detects audio peak, swells, and post-audio silence drops from RMS envelopes', () => {
    const envelope = [
      { time: 0.125, level: 0.05 },
      { time: 0.375, level: 0.1 },
      { time: 0.625, level: 0.25 },
      { time: 0.875, level: 0.55 },
      { time: 1.125, level: 0.9 },
      { time: 1.375, level: 0.005 },
      { time: 1.625, level: 0.004 },
    ];
    const dyn = analyzeAudioDynamics(envelope, 0.25);
    expect(dyn.peak).toEqual({ time: 1.125, level: 0.9 });
    expect(dyn.swells).toHaveLength(1);
    expect(dyn.swells[0]).toMatchObject({ from: 0, to: 1.25 });
    expect(dyn.swells[0]!.gainDb).toBeGreaterThan(20);
    expect(dyn.silences).toHaveLength(1);
    expect(dyn.silences[0]).toMatchObject({ from: 1.25, to: 1.75, duration: 0.5, dropAfterAudio: true });
  });

  it('detects outer dark borders and hairline seams in grayscale frames without false positives', () => {
    const w = 100;
    const h = 80;
    const clean = new Uint8Array(w * h).fill(140);
    expect(detectEdgeSeams(clean, w, h)).toEqual([]);

    const darkLeft = Uint8Array.from(clean);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < 5; x += 1) darkLeft[y * w + x] = 2;
    }
    expect(detectEdgeSeams(darkLeft, w, h)).toContainEqual(
      expect.objectContaining({ edge: 'left', kind: 'dark-border', widthPx: 5 }),
    );

    const brightTopSeam = Uint8Array.from(clean);
    for (let x = 0; x < w; x += 1) {
      brightTopSeam[x] = 220;
      brightTopSeam[w + x] = 220;
    }
    expect(detectEdgeSeams(brightTopSeam, w, h)).toContainEqual(
      expect.objectContaining({ edge: 'top', kind: 'seam', widthPx: 2 }),
    );
  });

  it('computes activeRange, deadRanges, and cut-to-audio alignment', () => {
    const motion = summarizeMotionSamples(
      [
        { time: 0.1, energy: 0.1 },
        { time: 0.3, energy: 0.1 },
        { time: 0.5, energy: 0.1 },
        { time: 0.7, energy: 8.5 },
        { time: 0.9, energy: 6.0 },
      ],
      0,
      1,
      5,
    );
    expect(motion.deadRanges).toEqual([{ from: 0, to: 0.6, duration: 0.6 }]);
    expect(motion.activeRange).toEqual({ from: 0.6, to: 1, duration: 0.4 });

    const sync = analyzeCutAudioAlignment(
      [{ time: 1.02, score: 0.8 }, { time: 2.5, score: 0.7 }],
      [{ time: 1.0, strength: 1 }, { time: 2.0, strength: 0.8 }],
    );
    expect(sync).toMatchObject({ cutsCount: 2, alignedCuts: 1, offBeatCuts: [2.5], maxOffsetSeconds: 0.5 });
  });

  it('parses ebur128 loudness summaries and flags clipping, quiet mixes, and high LRA', () => {
    const sample = [
      '[Parsed_ebur128_0 @ 0x1] Summary:',
      '  Integrated loudness:',
      '    I:         -11.2 LUFS',
      '  Loudness range:',
      '    LRA:        14.5 LU',
      '  True peak:',
      '    Peak:        0.3 dBFS',
    ].join('\n');
    const parsed = parseEbur128Summary(sample);
    expect(parsed).toMatchObject({
      integratedLufs: -11.2,
      lra: 14.5,
      truePeakDbfs: 0.3,
      targetLufs: -14,
      maxTruePeakDbfs: -1,
    });
    expect(parsed.warnings.some((w) => /clipping/i.test(w))).toBe(true);
    expect(parsed.warnings.some((w) => /LRA/i.test(w))).toBe(true);

    const quietParsed = parseEbur128Summary(
      'Summary:\n  Integrated loudness:\n    I: -28.0 LUFS\n  Loudness range:\n    LRA: 2.0 LU\n  True peak:\n    Peak: -inf dBFS',
    );
    expect(quietParsed.truePeakDbfs).toBeNull();
    expect(quietParsed.warnings.some((w) => /very quiet/i.test(w))).toBe(true);
  });

  it('measures real audio loudness via ebur128 in inspect and honors --no-audio-qc', async () => {
    const project = path.join(workDir, 'inspect-loud-proj');
    mkdirSync(project, { recursive: true });
    const loudClip = path.join(workDir, 'loud-sine.mp4');
    const ffmpeg = await resolveFfmpeg();
    const r = await exec(ffmpeg.path, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-af', 'volume=1.0',
      '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      loudClip,
    ]);
    if (r.exitCode !== 0) throw new Error(`loud setup failed: ${r.stderr}`);

    const res = await inspectVideo(loudClip, { tiles: '4', maxTruePeak: '-20' }, { cwd: project });
    expect(res.audio?.loudness).toBeDefined();
    expect(res.audio?.loudness?.integratedLufs).not.toBeNull();
    expect(res.audio?.loudness?.truePeakDbfs).not.toBeNull();
    expect(res.warnings.some((w) => /True peak/i.test(w))).toBe(true);

    const skipped = await inspectVideo(loudClip, { tiles: '4', audioQc: false }, { cwd: project });
    expect(skipped.audio).toBeNull();
  }, 30_000);

  it('supports --fast-seek and --step with cleanup and skipped full-decode QA (#20)', async () => {
    const project = path.join(workDir, 'inspect-fast-seek-proj');
    mkdirSync(project, { recursive: true });
    const res = await inspectVideo(fullFrameClip, { fastSeek: true, step: '0.75', columns: '2' }, { cwd: project });
    expect(res.fastSeek).toBe(true);
    expect(res.audio).toBeNull();
    expect(res.crop).toBeNull();
    expect(res.tiles.map((t) => t.timestamp)).toEqual([0, 0.75, 1.5, 2.25]);
    expect(res.grid).toMatchObject({ cols: 2, rows: 2, tiles: 4 });
    expect(res.warnings.some((w) => /Fast-seek/i.test(w))).toBe(true);
    expect(existsSync(path.join(project, res.sheet))).toBe(true);
    const { readdirSync } = await import('node:fs');
    const leftover = readdirSync(path.join(project, '.bayaan', 'inspect')).filter((f) => f.startsWith('.fast-seek-'));
    expect(leftover).toEqual([]);

    const capped = await inspectVideo(fullFrameClip, { step: '0.5', tiles: '3' }, { cwd: project });
    expect(capped.tiles).toHaveLength(3);
    expect(capped.warnings.some((w) => /Capped --step/i.test(w))).toBe(true);
  }, 30_000);
});

describe('subtitles and new --srt', () => {
  it('parses SRT/VTT cues, strips tags, finds vocal pauses, and scaffolds src/lyrics.ts', async () => {
    const parsed = parseSubtitles([
      '1',
      '00:00:00,200 --> 00:00:01,000',
      '<i>First line</i>',
      '',
      '2',
      '00:00:01,600 --> 00:00:02,500',
      'Second',
      'line',
    ].join('\n'));
    expect(parsed).toEqual([
      { start: 0.2, end: 1, text: 'First line' },
      { start: 1.6, end: 2.5, text: 'Second line' },
    ]);

    const timeline = buildLyricsTimeline(parsed, 25, 75);
    expect(timeline.cues[0]).toMatchObject({ index: 0, from: 5, durationInFrames: 20 });
    expect(timeline.vocalPauses).toEqual([{ afterCue: 0, start: 1, end: 1.6, duration: 0.6, from: 25, durationInFrames: 15 }]);

    const vtt = parseSubtitles('WEBVTT\n\n00:00.500 --> 00:01.500\nHello world\n');
    expect(vtt).toEqual([{ start: 0.5, end: 1.5, text: 'Hello world' }]);

    const refDir = path.join(workDir, 'srt-workspace');
    mkdirSync(refDir, { recursive: true });
    await analyzeVideo(fullFrameClip, { name: 'full' }, { cwd: refDir });
    const srtPath = path.join(refDir, 'vocals.srt');
    writeFileSync(srtPath, '1\n00:00:00,200 --> 00:00:01,000\nBar one\n\n2\n00:00:01,500 --> 00:00:02,400\nBar two\n');

    const editDir = path.join(refDir, 'edit');
    const scaffolded = await scaffoldProject(editDir, { fromRef: 'full', srt: srtPath }, { cwd: refDir });
    expect(scaffolded.lyrics).toBe('src/lyrics.ts');
    expect(scaffolded.counts).toMatchObject({ cues: 2, pauses: 1 });
    expect(scaffolded.files).toContain('src/lyrics.ts');
    const lyricsCode = readFileSync(path.join(editDir, 'src/lyrics.ts'), 'utf8');
    expect(lyricsCode).toContain('export const lyrics');
    expect(lyricsCode).toContain('Bar one');
    expect(lyricsCode).toContain('export const vocalPauses');
  }, 30_000);
});

describe('reference lookup fallback', () => {
  it('finds basename-only reference videos in parent or <name>/ sibling directories', async () => {
    const parent = path.join(workDir, 'parent-lookup');
    const sub = path.join(parent, 'edit');
    const metaDir = path.join(sub, '.bayaan', 'reference', 'ref');
    mkdirSync(metaDir, { recursive: true });
    const clipInParent = path.join(parent, 'sample.mp4');
    writeFileSync(clipInParent, 'placeholder');
    writeFileSync(path.join(metaDir, 'meta.json'), JSON.stringify({ source: 'sample.mp4' }));

    const resolved = await resolveReferenceVideo(undefined, [sub], sub);
    expect(resolved).toEqual({ name: 'ref', video: clipInParent });
  });
});

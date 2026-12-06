import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeVideo,
  buildLyricsTimeline,
  createOutput,
  exec,
  inspectVideo,
  metaFileSchema,
  parseCropDetect,
  parseSubtitles,
  resolveFfmpeg,
  scaffoldProject,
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

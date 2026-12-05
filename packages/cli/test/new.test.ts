import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTimeline, renderTemplate, scaffoldProject } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('buildTimeline', () => {
  it('rounds cut times to the nearest composition frame and ends the last scene at the duration', () => {
    const timeline = buildTimeline({
      scenes: [
        { start: 0, end: 1.23 },
        { start: 1.23, end: 2.519 },
        { start: 2.519, end: 4.01 },
      ],
      beats: [],
      fps: 30,
      duration: 4.01,
    });

    expect(timeline.durationInFrames).toBe(120);
    expect(timeline.scenes.map((s) => [s.id, s.from, s.durationInFrames])).toEqual([
      ['scene01', 0, 37],
      ['scene02', 37, 39],
      ['scene03', 76, 44],
    ]);
    expect(timeline.scenes.map((s) => s.refRange)).toEqual([[0, 1.23], [1.23, 2.519], [2.519, 4.01]]);
  });

  it('yields a single full-length scene when no cut was detected', () => {
    for (const scenes of [[{ start: 0, end: 2.5 }], []]) {
      const timeline = buildTimeline({ scenes, beats: [], fps: 24, duration: 2.5 });

      expect(timeline.scenes).toEqual([
        { index: 0, id: 'scene01', refIndex: 0, from: 0, durationInFrames: 60, refRange: [0, 2.5] },
      ]);
    }
  });

  it('merges scenes that would start on an already used frame, keeping their reference range', () => {
    const timeline = buildTimeline({
      scenes: [
        { start: 0, end: 1 },
        { start: 1, end: 1.01 },
        { start: 1.01, end: 1.99 },
        { start: 1.99, end: 2 },
      ],
      beats: [],
      fps: 25,
      duration: 2,
    });

    expect(timeline.scenes.map((s) => [s.from, s.durationInFrames, s.refIndex, s.refRange])).toEqual([
      [0, 25, 0, [0, 1]],
      [25, 25, 1, [1, 2]],
    ]);
  });

  it('converts beats to unique ascending frames inside the composition', () => {
    const timeline = buildTimeline({
      scenes: [{ start: 0, end: 2 }],
      beats: [{ time: 1.5 }, { time: 0.49 }, { time: 0.51 }, { time: 2 }],
      fps: 25,
      duration: 2,
    });

    expect(timeline.beats).toEqual([12, 13, 38]);
  });

  it('snaps near-integer frame rates and keeps fractional broadcast rates', () => {
    expect(buildTimeline({ scenes: [], beats: [], fps: 25.0004, duration: 1 }).fps).toBe(25);
    const ntsc = buildTimeline({ scenes: [], beats: [], fps: 29.97003, duration: 10 });
    expect(ntsc.fps).toBe(29.97);
    expect(ntsc.durationInFrames).toBe(300);
  });
});

describe('renderTemplate', () => {
  it('replaces __KEY__ tokens and leaves JSX braces alone', () => {
    const out = renderTemplate('<A style={{fps: __FPS__}} id="__ID__" />', { FPS: 30, ID: 'Spot' });

    expect(out).toBe('<A style={{fps: 30}} id="Spot" />');
  });

  it('throws when a token has no value', () => {
    expect(() => renderTemplate('fps = __FPS__', {}, 'x.tmpl')).toThrow(/x\.tmpl uses __FPS__/);
  });
});

describe('scaffoldProject', () => {
  let cwd: string;

  function writeReference(root: string, name = 'demo'): void {
    const dir = path.join(root, '.bayaan', 'reference', name);
    mkdirSync(path.join(dir, 'frames', '4'), { recursive: true });
    const json = (file: string, value: unknown) => writeFileSync(path.join(dir, file), JSON.stringify(value));
    json('meta.json', {
      name, source: path.join(root, 'demo.mp4'), duration: 2, fps: 30, width: 1080, height: 1920,
      videoCodec: 'h264', format: 'mp4', audioStreams: [],
    });
    json('scenes.json', {
      threshold: 0.3, duration: 2, cuts: [{ time: 0.8, score: 0.9 }],
      scenes: [
        { index: 0, start: 0, end: 0.8, duration: 0.8, cutScore: null },
        { index: 1, start: 0.8, end: 2, duration: 1.2, cutScore: 0.9 },
      ],
    });
    json('beats.json', { method: 'energy-envelope', audioStream: null, windowSeconds: 0.02, bpm: null, beats: [{ time: 1, strength: 1 }] });
    json('palette.json', {
      sampleFps: 4,
      overall: [{ hex: '#101820', weight: 0.6 }, { hex: '#f2aa4c', weight: 0.4 }],
      scenes: [
        { index: 0, start: 0, end: 0.8, colors: [{ hex: '#101820', weight: 1 }] },
        { index: 1, start: 0.8, end: 2, colors: [{ hex: '#f2aa4c', weight: 1 }] },
      ],
    });
    for (const t of ['000000.000', '000000.250', '000000.500', '000000.750', '000001.000', '000001.750']) {
      writeFileSync(path.join(dir, 'frames', '4', `t${t}.jpg`), '');
    }
  }

  const read = (...parts: string[]) => readFileSync(path.join(cwd, ...parts), 'utf8');

  beforeEach(() => {
    const tmpRoot = path.join(packageDir, '.test-tmp');
    mkdirSync(tmpRoot, { recursive: true });
    cwd = mkdtempSync(path.join(tmpRoot, 'new-'));
    writeReference(cwd);
  });

  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('generates a Remotion project matched to the reference and copies the reference into it', async () => {
    const result = await scaffoldProject('spot', { fromRef: 'demo' }, { cwd });

    expect(result).toMatchObject({
      directory: 'spot',
      reference: { name: 'demo', directory: 'spot/.bayaan/reference/demo', copiedFrom: '.bayaan/reference/demo' },
      composition: { id: 'Demo', fps: 30, width: 1080, height: 1920, durationInFrames: 60 },
      counts: { scenes: 2, beats: 1 },
      audio: null,
      nextSteps: ['cd spot', 'npm install', 'npm run dev'],
      license: { url: 'https://remotion.dev/license' },
    });
    expect(result.files).toEqual(expect.arrayContaining(['.gitignore', 'src/scenes/Scene01.tsx', 'src/scenes/Scene02.tsx']));
    expect(existsSync(path.join(cwd, 'spot', '.bayaan', 'reference', 'demo', 'frames', '4', 't000001.750.jpg'))).toBe(true);

    for (const file of result.files) expect(read('spot', file)).not.toMatch(/__[A-Z][A-Z0-9_]*__/);
    expect(JSON.parse(read('spot', 'package.json'))).toMatchObject({ name: 'spot', dependencies: { remotion: '4.0.547' } });

    const timeline = read('spot', 'src', 'timeline.ts');
    expect(timeline).toContain('{id: "scene01", from: 0, durationInFrames: 24, refRange: [0, 0.8]},');
    expect(timeline).toContain('{id: "scene02", from: 24, durationInFrames: 36, refRange: [0.8, 2]},');
    expect(timeline).toContain('export const beats: readonly number[] = [30];');
    expect(timeline).toContain('audio: null as string | null');
    expect(read('spot', 'src', 'theme.ts')).toContain('scene02: ["#f2aa4c"],');

    const stub = read('spot', 'src', 'scenes', 'Scene02.tsx');
    expect(stub).toContain('Reference range: 0.8s–2s (composition frames 24–59 @ 30 fps)');
    expect(stub).toContain('.bayaan/reference/demo/frames/4/t000001.000.jpg … t000001.750.jpg (2 frames)');
  });

  it('uses the project reference in place when the target already has one', async () => {
    const project = path.join(cwd, 'existing');
    writeReference(project);

    const result = await scaffoldProject('existing', { fromRef: 'demo' }, { cwd });

    expect(result.reference.copiedFrom).toBeNull();
  });

  it('refuses a non-empty directory without --force and leaves it untouched', async () => {
    mkdirSync(path.join(cwd, 'busy'));
    writeFileSync(path.join(cwd, 'busy', 'notes.txt'), 'keep');

    await expect(scaffoldProject('busy', { fromRef: 'demo' }, { cwd })).rejects.toThrow(/not empty.*--force/);
    expect(existsSync(path.join(cwd, 'busy', 'package.json'))).toBe(false);
    expect(existsSync(path.join(cwd, 'busy', '.bayaan'))).toBe(false);

    await scaffoldProject('busy', { fromRef: 'demo', force: true }, { cwd });
    expect(read('busy', 'notes.txt')).toBe('keep');
    expect(existsSync(path.join(cwd, 'busy', 'src', 'Root.tsx'))).toBe(true);
  });

  it('merges .gitignore and backs up other user files before --force overwrites them', async () => {
    const project = path.join(cwd, 'spot');
    mkdirSync(path.join(project, 'src'), { recursive: true });
    writeFileSync(path.join(project, 'package.json'), '{"name":"custom"}\n');
    writeFileSync(path.join(project, '.gitignore'), 'node_modules/\nmy-private-folder/\n');
    writeFileSync(path.join(project, 'README.md'), '# My project\n');

    const result = await scaffoldProject('spot', { fromRef: 'demo', force: true }, { cwd });

    expect(read('spot', '.gitignore')).toContain('my-private-folder/');
    expect(read('spot', '.gitignore')).toContain('.bayaan/zoom/');
    expect(JSON.parse(read('spot', 'package.json'))).toMatchObject({ name: 'spot' });
    expect(read('spot', 'README.md')).toContain('scaffolded by [bayaan]');

    const backups = readdirSync(path.join(project, '.bayaan', 'backups'), { recursive: true }) as string[];
    expect(backups.some((file) => file.endsWith(path.join('package.json')))).toBe(true);
    expect(backups.some((file) => file.endsWith(path.join('README.md')))).toBe(true);
    const backupPackage = backups.find((file) => file.endsWith(path.join('package.json'))) as string;
    expect(readFileSync(path.join(project, '.bayaan', 'backups', backupPackage), 'utf8')).toBe('{"name":"custom"}\n');
    expect(result.warnings.join(' ')).toMatch(/backed up 2 existing files/);
  });

  it('treats a directory holding only the .bayaan workspace as empty (scaffolding into cwd)', async () => {
    const result = await scaffoldProject(undefined, { fromRef: 'demo' }, { cwd });

    expect(result.directory).toBe('.');
    expect(result.nextSteps).toEqual(['npm install', 'npm run dev']);
  });

  it('fails with the available references when the name is unknown', async () => {
    await expect(scaffoldProject('x', { fromRef: 'other' }, { cwd })).rejects.toThrow(/"other" not found.*Available: demo/);
  });
});

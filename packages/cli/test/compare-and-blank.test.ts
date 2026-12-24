import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import {
  compareReferences,
  exec,
  analyzeVideo,
  resolveFfmpeg,
  scaffoldProject,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let workDir: string;
let clipWithAudio: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'compare-blank-'));
  clipWithAudio = path.join(workDir, 'sample.mp4');
  const ffmpeg = await resolveFfmpeg();
  const r = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=25:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-map', '2:a',
    '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    clipWithAudio,
  ]);
  if (r.exitCode !== 0) throw new Error(`setup failed: ${r.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bayaan compare and new --blank / --no-ref-audio (#18)', () => {
  it('aggregates multiple references into a comparison table and JSON', async () => {
    const ws = path.join(workDir, 'cmp-ws');
    const writeRef = (name: string, duration: number, cuts: number[], bpm: number | null, silences: number, colors: string[]) => {
      const dir = path.join(ws, '.bayaan', 'reference', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, 'meta.json'),
        JSON.stringify({ name, source: `${name}.mp4`, duration, fps: 30, width: 1920, height: 1080, videoCodec: 'h264', format: 'mp4', audioStreams: [] }),
      );
      const starts = [0, ...cuts];
      const scenes = starts.map((s, i) => ({ index: i, start: s, end: starts[i + 1] ?? duration, duration: (starts[i + 1] ?? duration) - s, cutScore: i === 0 ? null : 0.8 }));
      writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify({ threshold: 0.3, duration, cuts: cuts.map((t) => ({ time: t, score: 0.8 })), scenes }));
      writeFileSync(
        path.join(dir, 'beats.json'),
        JSON.stringify({
          method: 'energy-envelope',
          audioStream: 1,
          windowSeconds: 0.023,
          bpm,
          beats: [],
          dynamics: { peak: null, swells: [], silences: Array.from({ length: silences }, (_, i) => ({ from: i, to: i + 0.5, duration: 0.5, dropAfterAudio: true })) },
        }),
      );
      writeFileSync(
        path.join(dir, 'palette.json'),
        JSON.stringify({ sampleFps: 4, overall: colors.map((hex) => ({ hex, weight: 0.5 })), scenes: [] }),
      );
    };

    writeRef('ref-a', 70, [1.5, 4, 18, 45, 65], 128, 2, ['#112233', '#ffffff']);
    writeRef('ref-b', 20, [2, 10], null, 0, ['#000000', '#ff5500']);

    const all = await compareReferences([], { cwd: ws });
    expect(all.count).toBe(2);
    expect(all.references[0]).toMatchObject({
      name: 'ref-a',
      cuts: { total: 5, first3s: 1, first15s: 2, first30s: 3, first60s: 4 },
      bpm: 128,
      silences: 2,
      palette: ['#112233', '#ffffff'],
    });
    expect(all.markdown).toContain('| ref-a |');
    expect(all.markdown).toContain('| ref-b |');

    const one = await compareReferences(['ref-b'], { cwd: ws });
    expect(one.count).toBe(1);
    expect(one.references[0]?.name).toBe('ref-b');

    // Add a transcript to ref-a and verify hook WPS + firstSpeechAt appear in JSON and Markdown.
    writeFileSync(
      path.join(ws, '.bayaan', 'reference', 'ref-a', 'transcript.json'),
      JSON.stringify({
        source: 'ref-a.mp4',
        provider: 'test',
        offsetS: 0,
        language: 'en',
        segments: [
          { start: 0.5, end: 5.5, text: 'one two three four five six seven eight nine ten', words: [] },
          { start: 10.0, end: 15.0, text: 'eleven twelve thirteen fourteen fifteen', words: [] },
        ],
      }),
    );
    const withSpeech = await compareReferences(['ref-a', 'ref-b'], { cwd: ws });
    expect(withSpeech.references[0]).toMatchObject({ firstSpeechAt: 0.5, hookWps15: 1, hookWps30: 0.5 });
    expect(withSpeech.markdown).toContain('Speech (15s/30s WPS, 1st)');
    expect(withSpeech.markdown).toContain('1.00/0.50 (0.5s)');

    // CLI smoke test (#32): invokes Commander's compare action with and without ref arguments.
    const prevCwd = process.cwd();
    const prevExitCode = process.exitCode;
    const chunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write);
    try {
      process.chdir(ws);

      chunks.length = 0;
      process.exitCode = undefined;
      expect(await main(['node', 'bayaan', 'compare', '--json'])).toBe(0);
      const cliAll = JSON.parse(chunks.join('')) as { ok: boolean; count: number; references: { name: string }[] };
      expect(cliAll.ok).toBe(true);
      expect(cliAll.count).toBe(2);

      chunks.length = 0;
      process.exitCode = undefined;
      expect(await main(['node', 'bayaan', 'compare', 'ref_a', 'ref-b', '--json'])).toBe(0);
      const cliNamed = JSON.parse(chunks.join('')) as { ok: boolean; count: number; references: { name: string }[] };
      expect(cliNamed.ok).toBe(true);
      expect(cliNamed.references.map((r) => r.name)).toEqual(['ref-a', 'ref-b']);

      chunks.length = 0;
      process.exitCode = undefined;
      expect(await main(['node', 'bayaan', 'compare'])).toBe(0);
      expect(chunks.join('')).toContain('| ref-a |');
    } finally {
      writeSpy.mockRestore();
      process.chdir(prevCwd);
      process.exitCode = prevExitCode;
    }
  });

  it('scaffolds a clean --blank project without reference media', async () => {
    const target = path.join(workDir, 'blank-app');
    const res = await scaffoldProject(target, { blank: true, fps: 60, width: 1920, height: 1080, duration: 10 }, { cwd: workDir });
    expect(res.composition).toMatchObject({ fps: 60, width: 1920, height: 1080, durationInFrames: 600 });
    expect(res.counts.scenes).toBe(1);
    expect(res.audio).toBeNull();
    expect(existsSync(path.join(target, '.bayaan', 'reference'))).toBe(false);
    expect(existsSync(path.join(target, 'public', 'audio'))).toBe(false);
    expect(readFileSync(path.join(target, 'src', 'timeline.ts'), 'utf8')).toContain('DURATION_IN_FRAMES = 600');
    const readme = readFileSync(path.join(target, 'README.md'), 'utf8');
    expect(readme).toContain('1920 × 1080 at 60 fps (600 frames)');
    expect(readme).not.toContain('recreation of the `blank-app` reference');
    expect(readme).toContain('bayaan inspect out/blank-app.mp4 --json');

    await expect(scaffoldProject(path.join(workDir, 'bad1'), {}, { cwd: workDir })).rejects.toThrow(/--from-ref|--blank/);
    await expect(scaffoldProject(path.join(workDir, 'bad2'), { blank: true, fromRef: 'x' }, { cwd: workDir })).rejects.toThrow(/not both/);
  });

  it('omits public/audio/reference.* when --no-ref-audio is passed', async () => {
    const ws = path.join(workDir, 'no-audio-ws');
    mkdirSync(ws, { recursive: true });
    await analyzeVideo(clipWithAudio, { name: 'sample' }, { cwd: ws });

    const edit = path.join(ws, 'edit');
    const res = await scaffoldProject(edit, { fromRef: 'sample', noRefAudio: true }, { cwd: ws });
    expect(res.audio).toBeNull();
    expect(existsSync(path.join(edit, 'public', 'audio'))).toBe(false);
    expect(res.files.some((f) => f.startsWith('public/audio/'))).toBe(false);
  }, 30_000);
});

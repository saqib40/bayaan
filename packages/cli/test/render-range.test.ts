import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BayaanError,
  ExitCode,
  MissingDependencyError,
  compositionFrameAt,
  createOutput,
  frameSelection,
  parseCompositions,
  planRenderFrames,
  renderArgs,
  renderDirName,
  renderRange,
  renderRangeMetaSchema,
  resolveRemotionCli,
  selectComposition,
  type CompositionInfo,
  type ExecFn,
} from '../src/index.js';
import { frameSpan, uniqueFrames } from '../src/render/range.js';

const spot: CompositionInfo = { id: 'Spot', fps: 25, width: 320, height: 240, durationInFrames: 100 };

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('planRenderFrames', () => {
  it('samples [from, to) at the requested fps with analyze-style timestamp names', () => {
    const frames = planRenderFrames({ from: 1, to: 2, fps: 10 }, spot);

    expect(frames).toHaveLength(10);
    expect(frames.map((f) => f.frame)).toEqual([25, 27, 30, 32, 35, 37, 40, 42, 45, 47]);
    expect(frames[3]).toEqual({ index: 3, timestamp: 1.3, frame: 32, file: 't000001.300.jpg' });
  });

  it('maps a timestamp to the frame on screen despite float noise (0.29 * 100 = 28.999…)', () => {
    const [first] = planRenderFrames({ from: 0.29, to: 0.3, fps: 100 }, { ...spot, fps: 100, durationInFrames: 400 });

    expect(first).toMatchObject({ timestamp: 0.29, frame: 29, file: 't000000.290.jpg' });
  });

  it('repeats a composition frame when sampling faster than the composition fps', () => {
    const frames = planRenderFrames({ from: 0, to: 0.5, fps: 20 }, { ...spot, fps: 10 });

    expect(frames.map((f) => f.frame)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(uniqueFrames(frames)).toEqual([0, 1, 2, 3, 4]);
  });

  it('counts a partial final sampling period as one more frame', () => {
    expect(planRenderFrames({ from: 0, to: 0.95, fps: 10 }, spot)).toHaveLength(10);
    expect(planRenderFrames({ from: 3.9, to: 4, fps: 25 }, spot).map((f) => f.frame)).toEqual([97, 98, 99]);
  });

  it.each([
    [{ from: 1, to: 4.5, fps: 10 }, /beyond the end of composition "Spot" \(duration 4\.000s, 100 frames @ 25 fps\)/],
    [{ from: 2, to: 2, fps: 10 }, /less than --to/],
    [{ from: -1, to: 2, fps: 10 }, /--from must be >= 0/],
    [{ from: 0, to: 1, fps: 0 }, /--fps must be greater than 0/],
    [{ from: 0, to: 1, fps: 121 }, /at most 120/],
  ])('rejects %o as a usage error', (range, message) => {
    const error = caught(() => planRenderFrames(range, spot));

    expect(error).toBeInstanceOf(BayaanError);
    expect((error as BayaanError).exitCode).toBe(ExitCode.UsageError);
    expect((error as Error).message).toMatch(message);
  });
});

describe('compositionFrameAt', () => {
  it('clamps to the first and last composition frame', () => {
    expect(compositionFrameAt(4, spot)).toBe(99);
    expect(compositionFrameAt(-0.5, spot)).toBe(0);
  });
});

describe('frame selection and naming', () => {
  it.each([
    [[5], '5', '5'],
    [[3, 4, 5], '3-5', '3-5'],
    [[0, 3, 6], '0,3,6', '0-6'],
  ])('selects %j as --frames=%s (span %s)', (frames, selection, span) => {
    expect(frameSelection(frames)).toBe(selection);
    expect(frameSpan(frames)).toBe(span);
  });

  it('names the output directory <from>-<to>@<fps>', () => {
    expect(renderDirName({ from: 1, to: 2.5, fps: 10 })).toBe('1.000-2.500@10');
  });
});

describe('parseCompositions / selectComposition', () => {
  const stdout = [
    'Bundling code        ━━━╸               21%',
    'Bundled code         ━━━━━━━━━━━━━━━━━━ 6700ms',
    'Got Headless Shell',
    '',
    'The following compositions are available:',
    '',
    '\u001b[1mSpot\u001b[22m    25      320x240        100 (4.00 sec)',
    'Teaser-2  29.97   1080x1920      300 (10.01 sec)',
  ].join('\n');

  it('reads id, fps, size and duration from the compositions table', () => {
    expect(parseCompositions(stdout)).toEqual([
      spot,
      { id: 'Teaser-2', fps: 29.97, width: 1080, height: 1920, durationInFrames: 300 },
    ]);
  });

  it('defaults to the only composition and requires --composition when there are several', () => {
    const all = parseCompositions(stdout);

    expect(selectComposition([spot], undefined)).toBe(spot);
    expect(selectComposition(all, 'Teaser-2').id).toBe('Teaser-2');
    expect(() => selectComposition(all, undefined)).toThrow(/several compositions \(Spot, Teaser-2\); pass --composition/);
    expect(() => selectComposition(all, 'Nope')).toThrow(/"Nope" not found\. Available: Spot, Teaser-2/);
  });
});

describe('resolveRemotionCli', () => {
  const cliPackage = JSON.stringify({ version: '4.0.547', bin: { remotion: 'remotion-cli.js', remotionb: 'remotionb-cli.js' } });
  const lookup = (platform: NodeJS.Platform, files: Record<string, string>) => ({
    platform,
    nodePath: platform === 'win32' ? 'C:\\node\\node.exe' : '/usr/bin/node',
    fileExists: (p: string) => p in files,
    readFile: (p: string) => files[p] ?? '',
  });

  it('runs the package bin script with node on POSIX, walking up to a hoisted install', () => {
    const cli = resolveRemotionCli(
      '/repo/apps/video',
      lookup('linux', {
        '/repo/node_modules/@remotion/cli/package.json': cliPackage,
        '/repo/node_modules/@remotion/cli/remotion-cli.js': '',
      }),
    );

    expect(cli).toEqual({
      command: '/usr/bin/node',
      args: ['/repo/node_modules/@remotion/cli/remotion-cli.js'],
      packageDir: '/repo/node_modules/@remotion/cli',
      version: '4.0.547',
    });
  });

  it('runs the bin script with node.exe on Windows instead of the remotion.cmd shim', () => {
    const cli = resolveRemotionCli(
      'C:\\work\\video',
      lookup('win32', {
        'C:\\work\\video\\node_modules\\@remotion\\cli\\package.json': cliPackage,
        'C:\\work\\video\\node_modules\\@remotion\\cli\\remotion-cli.js': '',
        'C:\\work\\video\\node_modules\\.bin\\remotion.cmd': '',
      }),
    );

    expect(cli.command).toBe('C:\\node\\node.exe');
    expect(cli.args).toEqual(['C:\\work\\video\\node_modules\\@remotion\\cli\\remotion-cli.js']);
  });

  it('fails with exit 2 and an npm install hint when @remotion/cli is not installed', () => {
    const error = caught(() => resolveRemotionCli('/repo/video', lookup('linux', {})));

    expect(error).toBeInstanceOf(MissingDependencyError);
    expect((error as BayaanError).exitCode).toBe(ExitCode.MissingDependency);
    expect((error as Error).message).toMatch(/@remotion\/cli.*Run `npm install`/);
  });
});

describe('renderArgs', () => {
  it('builds a quiet JPEG image-sequence render of the selected frames', () => {
    expect(
      renderArgs({ entry: 'src/index.ts', compositionId: 'Spot', outDir: '/out dir', frames: '0,3,6', jpegQuality: 90, verbose: false }),
    ).toEqual([
      'render', 'src/index.ts', 'Spot', '/out dir',
      '--sequence', '--frames=0,3,6', '--image-format=jpeg', '--jpeg-quality=90', '--overwrite', '--log=error',
    ]);
  });
});

describe('renderRange (fake Remotion)', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const tmpRoot = path.join(testDir, '..', '.test-tmp');
  let project: string;
  const output = createOutput({});
  const table = 'The following compositions are available:\n\nSpot    25      320x240        100 (4.00 sec)\n';

  beforeEach(() => {
    mkdirSync(tmpRoot, { recursive: true });
    project = mkdtempSync(path.join(tmpRoot, 'render-range-'));
    mkdirSync(path.join(project, 'src'));
    writeFileSync(path.join(project, 'src', 'index.ts'), '');
    const cliDir = path.join(project, 'node_modules', '@remotion', 'cli');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(path.join(cliDir, 'package.json'), JSON.stringify({ version: '4.0.100', bin: { remotion: 'remotion-cli.js' } }));
    writeFileSync(path.join(cliDir, 'remotion-cli.js'), '');
  });

  afterEach(() => rmSync(project, { recursive: true, force: true }));

  /** Writes `element-<frame>.jpeg` for every frame in `--frames`; optionally rejects comma lists like old Remotion. */
  function fakeRemotion(options: { rejectLists?: boolean } = {}) {
    return vi.fn<ExecFn>(async (_file, args) => {
      if (args.includes('compositions')) return { exitCode: 0, stdout: table, stderr: '' };
      const outDir = args[4] as string;
      const selection = (args.find((a) => a.startsWith('--frames=')) as string).slice('--frames='.length);
      if (selection.includes(',') && options.rejectLists) {
        return { exitCode: 1, stdout: '', stderr: 'Error: --frames flag must be a number or 2 numbers separated by -' };
      }
      const frames = selection.includes(',')
        ? selection.split(',').map(Number)
        : (() => {
            const [a, b = a] = selection.split('-').map(Number);
            return Array.from({ length: b! - a! + 1 }, (_, i) => a! + i);
          })();
      for (const frame of frames) writeFileSync(path.join(outDir, `element-${String(frame).padStart(2, '0')}.jpeg`), `frame ${frame}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    });
  }

  it('renders only the sampled frames and writes timestamp-named JPGs plus meta.json', async () => {
    const exec = fakeRemotion();

    const result = await renderRange({ from: '1', to: '2', fps: '10' }, output, { cwd: project, exec });

    const renderCall = exec.mock.calls[1]!;
    expect(renderCall[1]).toContain('--frames=25,27,30,32,35,37,40,42,45,47');
    expect(renderCall[2]).toMatchObject({ cwd: project });
    expect(result).toMatchObject({ frameCount: 10, renderedFrames: 10, strategy: 'selected', fps: 10 });
    expect(result.outDir).toBe(path.join(project, '.bayaan', 'renders', '1.000-2.000@10'));
    const files = readdirSync(result.outDir).sort();
    expect(files).toEqual([...result.frames.map((f) => f.file), 'meta.json'].sort());
    expect(readFileSync(path.join(result.outDir, 't000001.300.jpg'), 'utf8')).toBe('frame 32');
    const meta = renderRangeMetaSchema.parse(JSON.parse(readFileSync(result.meta, 'utf8')));
    expect(meta).toMatchObject({ composition: spot, range: { from: 1, to: 2 }, remotionVersion: '4.0.100' });
  });

  it('defaults --fps to the composition fps', async () => {
    const result = await renderRange({ from: '0', to: '0.2' }, output, { cwd: project, exec: fakeRemotion() });

    expect(result.fps).toBe(25);
    expect(result.frames.map((f) => f.frame)).toEqual([0, 1, 2, 3, 4]);
  });

  it('falls back to the covering span on Remotion versions without frame lists, keeping only sampled frames', async () => {
    const exec = fakeRemotion({ rejectLists: true });

    const result = await renderRange({ from: '0', to: '0.4', fps: '5' }, output, { cwd: project, exec });

    expect(exec.mock.calls[2]![1]).toContain('--frames=0-5');
    expect(result.strategy).toBe('span');
    expect(readdirSync(result.outDir).sort()).toEqual(['meta.json', 't000000.000.jpg', 't000000.200.jpg']);
  });

  it('rejects a missing entry point before invoking Remotion', async () => {
    const exec = fakeRemotion();

    await expect(renderRange({ from: '0', to: '1', entry: 'src/missing.ts' }, output, { cwd: project, exec })).rejects.toThrow(
      /Entry point not found: src\/missing\.ts/,
    );
    expect(exec).not.toHaveBeenCalled();
  });

  it('rejects an entry point that is not a regular file', async () => {
    const exec = fakeRemotion();
    mkdirSync(path.join(project, 'src', 'entry-dir'));

    await expect(renderRange({ from: '0', to: '1', entry: 'src/entry-dir' }, output, { cwd: project, exec })).rejects.toThrow(
      /Entry point is not a regular file: src\/entry-dir/,
    );
    expect(exec).not.toHaveBeenCalled();
  });
});

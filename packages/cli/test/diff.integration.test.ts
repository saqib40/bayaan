import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOutput, diffRange, exec as realExec, resolveFfmpeg, type ExecFn } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist/cli.js');
const workDir = path.join(packageDir, '.test-tmp', 'diff-integration');
const FPS = 30;
const SIZE = '160x90';

// Four 2s shots with hard cuts at 2, 4 and 6s; every shot moves.
const shots = {
  a: `testsrc2=s=${SIZE}:r=${FPS}`,
  b: `mandelbrot=s=${SIZE}:r=${FPS}`,
  c: `life=s=${SIZE}:r=${FPS}:seed=7:mold=10:ratio=0.3:life_color=#ff00ff:death_color=#003300`,
  d: `cellauto=s=${SIZE}:r=${FPS}:rule=110`,
};
const shot = (source: string, label: string, duration: number) => `${source},trim=duration=${duration},setpts=PTS-STARTPTS[${label}]`;
const REFERENCE_GRAPH = [shot(shots.a, 'a', 2), shot(shots.b, 'b', 2), shot(shots.c, 'c', 2), shot(shots.d, 'd', 2), '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]'].join(';');
// Broken render: the cut at 4s comes 0.5s late (4.5s), and the first second of the last shot (6–7s) is frozen.
const RENDER_GRAPH = [
  shot(shots.a, 'a', 2),
  shot(shots.b, 'b', 2.5),
  shot(shots.c, 'c', 1.5),
  `${shots.d},trim=duration=2,loop=loop=${FPS}:size=1:start=0,setpts=N/${FPS}/TB,trim=duration=2[d]`,
  '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
].join(';');

// Empty PATH hides any system ffmpeg so the bundled binaries are exercised, as in CI.
function runCli(args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, PATH: '', Path: '', BAYAAN_FFMPEG: '', BAYAAN_FFPROBE: '' };
  return execa(process.execPath, [cliPath, ...args], { cwd: workDir, env, extendEnv: false, reject: false });
}

async function makeVideo(ffmpeg: string, graph: string, file: string): Promise<void> {
  await execa(ffmpeg, ['-v', 'error', '-y', '-filter_complex', graph, '-map', '[v]', '-r', String(FPS), '-c:v', 'mpeg4', '-q:v', '3', path.join(workDir, file)]);
}

const overlaps = (w: { from: number; to: number }, from: number, to: number) => w.from < to && from < w.to;

describe('bayaan diff / check (built CLI, synthetic videos)', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });
    await makeVideo(ffmpeg.path, REFERENCE_GRAPH, 'ref.mp4');
    await makeVideo(ffmpeg.path, RENDER_GRAPH, 'render.mp4');
  }, 60_000);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('diff reports the 0.5s late cut, writes grids, metrics and report, and exits 3', async () => {
    const result = await runCli(['--json', 'diff', '--from', '3', '--to', '5', '--ref', 'ref.mp4', '--render', 'render.mp4']);

    expect(result.exitCode).toBe(3);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({ ok: true, drift: true, range: { from: 3, to: 5 }, fps: 10 });
    expect(json.score).toBeGreaterThan(json.threshold);
    const late = json.cuts.find((c: { status: string }) => c.status === 'matched');
    expect(late.ref).toBeCloseTo(4, 1);
    expect(late.offset).toBeCloseTo(0.5, 1);
    const outDir = path.join(workDir, '.bayaan', 'diffs', '3.000-5.000@10');
    const files = await readdir(outDir);
    expect(files).toEqual(expect.arrayContaining(['metrics.json', 'report.md', 'grid-01.jpg']));
    const report = await readFile(path.join(outDir, 'report.md'), 'utf8');
    expect(report).toMatch(/\*\*DRIFT\*\*/);
    expect(report).toMatch(/Cut at 4\.00s in reference is 0\.5\ds late in render/);
    expect(report).toMatch(/`bayaan zoom ref\.mp4 --from \d\.\d\d --to \d\.\d\d --fps 30`/);
  });

  it('diff flags the frozen range as much less motion', async () => {
    const result = await runCli(['--json', 'diff', '--from', '5.5', '--to', '7', '--ref', 'ref.mp4', '--render', 'render.mp4']);

    expect(result.exitCode).toBe(3);
    const json = JSON.parse(result.stdout);
    const frozen = json.hints.find((h: { kind: string }) => h.kind === 'motion');
    expect(frozen.message).toMatch(/^Render has much less motion/);
    expect(overlaps(frozen, 6, 7)).toBe(true);
  });

  it('check ranks the two broken windows first and exits 3', async () => {
    const result = await runCli(['--json', 'check', '--ref', 'ref.mp4', '--render', 'render.mp4']);

    expect(result.exitCode).toBe(3);
    const json = JSON.parse(result.stdout);
    const [first, second, third] = json.top;
    expect(overlaps(first, 4, 4.5)).toBe(true);
    expect(overlaps(second, 6, 7)).toBe(true);
    expect(first.score).toBeGreaterThan(json.threshold);
    expect(first.next).toHaveLength(2);
    expect(second.score).toBeGreaterThan(json.threshold);
    expect(third.score).toBeLessThan(json.threshold);
    expect(await readFile(path.join(workDir, '.bayaan', 'diffs', 'check', 'report.md'), 'utf8')).toMatch(/^# bayaan check 0\.00–8\.00s/);
  });

  it('suggests a dry run only for a real shared boundary, using project fps rather than check fps', async () => {
    const project = 'roll preview';
    const dir = path.join(workDir, project, 'src');
    await mkdir(dir, { recursive: true });
    const args = ['--json', 'check', '--ref', 'ref.mp4', '--render', 'render.mp4', '--project', project];
    for (const frame of [108, 109]) {
      const source = `export const FPS = 24;
        export const DURATION_IN_FRAMES = 192;
        export const scenes = [
          {id:'a', from:0, durationInFrames:${frame}},
          {id:'b', from:${frame}, durationInFrames:${144 - frame}},
          {id:'c', from:144, durationInFrames:48}
        ];`;
      await writeFile(path.join(dir, 'timeline.ts'), source);
      const result = await runCli(args);
      expect(result.exitCode).toBe(3);
      const next = JSON.parse(result.stdout).top[0].next;
      if (frame === 108) {
        expect(next[2], JSON.stringify(JSON.parse(result.stdout).cuts)).toBe(
          "bayaan timeline roll --from-frame 108 --to-frame 96 --project 'roll preview' --dry-run --json");
      } else {
        expect(next).toHaveLength(2);
      }
      expect(await readFile(path.join(dir, 'timeline.ts'), 'utf8')).toBe(source);
    }
  });

  it('scores identical videos ~0 and exits 0, resolving --ref by analyzed reference name', async () => {
    const refDir = path.join(workDir, '.bayaan', 'reference', 'spot');
    await mkdir(refDir, { recursive: true });
    await writeFile(path.join(refDir, 'meta.json'), JSON.stringify({ name: 'spot', source: path.join(workDir, 'ref.mp4') }));

    const check = await runCli(['--json', 'check', '--ref', 'spot', '--render', 'ref.mp4']);
    const diff = await runCli(['--json', 'diff', '--from', '3', '--to', '5', '--render', 'ref.mp4']);

    expect(check.exitCode).toBe(0);
    expect(JSON.parse(check.stdout).score).toBeLessThan(0.02);
    expect(diff.exitCode).toBe(0);
    expect(JSON.parse(diff.stdout)).toMatchObject({ drift: false, reference: { name: 'spot' }, next: [] });
  });

  it('renders the range from a Remotion project when --render is omitted', async () => {
    const project = path.join(workDir, 'project');
    const cliDir = path.join(project, 'node_modules', '@remotion', 'cli');
    await mkdir(cliDir, { recursive: true });
    await mkdir(path.join(project, 'src'), { recursive: true });
    await writeFile(path.join(project, 'src', 'index.ts'), '');
    await writeFile(path.join(cliDir, 'package.json'), JSON.stringify({ version: '4.0.100', bin: { remotion: 'remotion-cli.js' } }));
    await writeFile(path.join(cliDir, 'remotion-cli.js'), '');
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });
    // Fake Remotion: lists one 8s composition and "renders" frames by extracting them from render.mp4.
    const exec: ExecFn = async (file, args, options) => {
      if (!String(args[0]).endsWith('remotion-cli.js')) return realExec(file, args, options);
      if (args.includes('compositions')) {
        return { exitCode: 0, stdout: `The following compositions are available:\n\nSpot    ${FPS}      160x90      240 (8.00 sec)\n`, stderr: '' };
      }
      const outDir = args[4] as string;
      const frames = (args.find((a) => a.startsWith('--frames=')) as string).slice('--frames='.length).split(/[,-]/).map(Number);
      const [first, last] = [Math.min(...frames), Math.max(...frames)];
      return realExec(ffmpeg.path, [
        '-v', 'error', '-y', '-i', path.join(workDir, 'render.mp4'),
        '-vf', `select='between(n,${first},${last})'`, '-vsync', '0', '-start_number', String(first),
        path.join(outDir, 'element-%03d.jpeg'),
      ]);
    };

    const result = await diffRange(
      { from: '3', to: '5', ref: path.join(workDir, 'ref.mp4'), project },
      createOutput({}),
      { cwd: workDir, exec },
    );

    expect(result.render.kind).toBe('project');
    expect(result.outDir).toBe(path.join(project, '.bayaan', 'diffs', '3.000-5.000@10'));
    expect(result.drift).toBe(true);
    expect(result.cuts.find((c) => c.status === 'matched')?.offset).toBeCloseTo(0.5, 1);
  });
});

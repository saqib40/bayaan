import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, frameFileName, renderRangeMetaSchema, renderRangeResultSchema, resolveFfmpeg, resolveFfprobe } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist', 'cli.js');
const slow = process.env.BAYAAN_SLOW_TESTS === '1';

let workDir: string;

// Synthetic reference: red 0–1.2s, white 1.2–2.8s, black 2.8–4s at 25 fps.
async function makeVideo(file: string): Promise<void> {
  const ffmpeg = await resolveFfmpeg();
  const color = (c: string, d: number) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x240:r=25:d=${d}`];
  const result = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...color('red', 1.2), ...color('white', 1.6), ...color('black', 1.2),
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p',
    file,
  ]);
  if (result.exitCode !== 0) throw new Error(`Could not generate test video: ${result.stderr}`);
}

function runCli(args: string[], cwd = workDir) {
  return execa(process.execPath, [cliPath, ...args], { cwd, reject: false });
}

const projectDir = () => path.join(workDir, 'spot-video');

describe('bayaan render-range (built CLI)', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    const tmpRoot = path.join(packageDir, '.test-tmp');
    mkdirSync(tmpRoot, { recursive: true });
    workDir = mkdtempSync(path.join(tmpRoot, 'render-range-it-'));
    await makeVideo(path.join(workDir, 'Spot.mp4'));
    const analyzed = await runCli(['--json', 'analyze', 'Spot.mp4']);
    if (analyzed.exitCode !== 0) throw new Error(`analyze failed: ${analyzed.stderr}`);
    const created = await runCli(['new', 'spot-video', '--from-ref', 'spot']);
    if (created.exitCode !== 0) throw new Error(`new failed: ${created.stdout}${created.stderr}`);
  }, 120_000);

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('exits 2 with an npm install hint when the project dependencies are not installed', async () => {
    const result = await runCli(['--json', 'render-range', '--from', '0', '--to', '1', '--project', 'spot-video']);

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, exitCode: 2, error: expect.stringContaining('npm install') });
  });

  // Installs Remotion from the npm registry and downloads Chrome Headless Shell: minutes, needs network.
  it.skipIf(!slow)('renders a 1s range at 10 fps into timestamp-named JPGs (BAYAAN_SLOW_TESTS=1)', async () => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const install = await execa(npm, ['install', '--no-audit', '--no-fund'], {
      cwd: projectDir(),
      reject: false,
      shell: process.platform === 'win32',
    });
    expect(install.exitCode, install.stderr).toBe(0);

    const result = await runCli(['--json', 'render-range', '--from', '1', '--to', '2', '--fps', '10'], projectDir());
    expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
    const rendered = renderRangeResultSchema.parse(JSON.parse(result.stdout));

    const expectedFiles = Array.from({ length: 10 }, (_, i) => frameFileName(1 + i / 10));
    expect(rendered.outDir).toBe(path.join(projectDir(), '.bayaan', 'renders', '1.000-2.000@10'));
    expect(readdirSync(rendered.outDir).sort()).toEqual([...expectedFiles, 'meta.json'].sort());
    const meta = renderRangeMetaSchema.parse(JSON.parse(readFileSync(path.join(rendered.outDir, 'meta.json'), 'utf8')));
    expect(meta).toMatchObject({
      composition: { id: 'Spot', fps: 25, width: 320, height: 240, durationInFrames: 100 },
      range: { from: 1, to: 2 },
      fps: 10,
      frameCount: 10,
    });
    expect(meta.frames.map((f) => [f.file, f.frame])).toEqual(expectedFiles.map((file, i) => [file, Math.floor((1 + i / 10) * 25 + 1e-6)]));

    const ffprobe = await resolveFfprobe();
    const probe = await exec(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(rendered.outDir, expectedFiles[0]!)]);
    expect(probe.stdout.trim()).toBe('320,240');
  }, 900_000);
});

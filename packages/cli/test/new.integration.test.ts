import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeResultSchema, exec, newResultSchema, resolveFfmpeg, resolveFfprobe, scenesFileSchema, type NewResult } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist', 'cli.js');
const slow = process.env.BAYAAN_SLOW_TESTS === '1';

let workDir: string;
let scaffold: NewResult;

// Synthetic reference: red 0–1.2s, white 1.2–2.8s, black 2.8–4s at 25 fps with a beep every 0.5s.
async function makeVideo(file: string): Promise<void> {
  const ffmpeg = await resolveFfmpeg();
  const color = (c: string, d: number) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x240:r=25:d=${d}`];
  const result = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...color('red', 1.2), ...color('white', 1.6), ...color('black', 1.2),
    '-f', 'lavfi', '-i', 'aevalsrc=0.8*sin(2*PI*880*t)*lt(mod(t\\,0.5)\\,0.1):s=44100:d=4',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a', '-c:a', 'aac',
    '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p',
    file,
  ]);
  if (result.exitCode !== 0) throw new Error(`Could not generate test video: ${result.stderr}`);
}

function runCli(args: string[]) {
  return execa(process.execPath, [cliPath, ...args], { cwd: workDir, reject: false });
}

const projectFile = (...parts: string[]) => path.join(workDir, 'spot-video', ...parts);

describe('bayaan new (built CLI)', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    const tmpRoot = path.join(packageDir, '.test-tmp');
    mkdirSync(tmpRoot, { recursive: true });
    workDir = mkdtempSync(path.join(tmpRoot, 'new-'));
    await makeVideo(path.join(workDir, 'Spot.mp4'));
    const analyzed = await runCli(['--json', 'analyze', 'Spot.mp4']);
    if (analyzed.exitCode !== 0) throw new Error(`analyze failed: ${analyzed.stderr}`);
    analyzeResultSchema.parse(JSON.parse(analyzed.stdout));

    const created = await runCli(['--json', 'new', 'spot-video', '--from-ref', 'spot']);
    if (created.exitCode !== 0) throw new Error(`new failed: ${created.stdout}${created.stderr}`);
    scaffold = newResultSchema.parse(JSON.parse(created.stdout));
  }, 120_000);

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('scaffolds a project whose composition, scenes and audio match the analyzed reference', async () => {
    expect(scaffold).toMatchObject({
      directory: 'spot-video',
      composition: { id: 'Spot', fps: 25, width: 320, height: 240, durationInFrames: 100 },
      counts: { scenes: 3 },
      audio: 'public/audio/reference.m4a',
      warnings: [],
    });
    expect(scaffold.counts.beats).toBeGreaterThanOrEqual(7);

    const scenes = scenesFileSchema.parse(JSON.parse(readFileSync(projectFile('.bayaan', 'reference', 'spot', 'scenes.json'), 'utf8')));
    const timeline = readFileSync(projectFile('src', 'timeline.ts'), 'utf8');
    for (const [i, scene] of scenes.scenes.entries()) {
      expect(timeline).toContain(`refRange: [${scene.start}, ${scene.end}]`);
      expect(existsSync(projectFile('src', 'scenes', `Scene0${i + 1}.tsx`))).toBe(true);
    }

    const ffprobe = await resolveFfprobe();
    const probe = await exec(ffprobe.path, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', projectFile('public', 'audio', 'reference.m4a')]);
    expect(probe.stdout.trim()).toBe('aac,audio');
    expect(readFileSync(projectFile('src', 'timeline.ts'), 'utf8')).toContain('audio: "audio/reference.m4a"');
  });

  it('prints the Remotion license notice and next steps without installing anything', async () => {
    const result = await runCli(['new', 'second', '--from-ref', 'spot']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('https://remotion.dev/license');
    expect(result.stdout).toMatch(/cd second\s+npm install\s+npm run dev/);
    expect(existsSync(path.join(workDir, 'second', 'node_modules'))).toBe(false);
  });

  it('exits 1 with a JSON error when the target directory is not empty', async () => {
    const result = await runCli(['--json', 'new', 'spot-video', '--from-ref', 'spot']);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('--force') });
  });

  // Installs Remotion from the npm registry and downloads Chrome Headless Shell: minutes, needs network.
  it.skipIf(!slow)('type-checks and registers the composition in Remotion (BAYAAN_SLOW_TESTS=1)', async () => {
    const cwd = projectFile();
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const run = (file: string, args: string[]) => execa(file, args, { cwd, reject: false, shell: process.platform === 'win32' });

    const install = await run(npm, ['install', '--no-audit', '--no-fund']);
    expect(install.exitCode, install.stderr).toBe(0);

    const tsc = await run(npx, ['tsc', '--noEmit']);
    expect(tsc.exitCode, `${tsc.stdout}${tsc.stderr}`).toBe(0);

    const compositions = await run(npx, ['remotion', 'compositions', 'src/index.ts']);
    expect(compositions.exitCode, compositions.stderr).toBe(0);
    expect(compositions.stdout).toMatch(/\bSpot\s+25\s+320x240\s+100\b/);
  }, 900_000);
});

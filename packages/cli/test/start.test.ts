import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeVideo,
  createOutput,
  resolveFfmpeg,
  runAnalyze,
  startProject,
  startResultSchema,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist', 'cli.js');
const workDir = path.join(packageDir, '.test-tmp', 'start-test');

function runCli(args: string[], cwd = workDir) {
  const env: Record<string, string | undefined> = { ...process.env, PATH: '', Path: '', BAYAAN_FFMPEG: '', BAYAAN_FFPROBE: '' };
  return execa(process.execPath, [cliPath, ...args], { cwd, env, extendEnv: false, reject: false });
}

describe('bayaan start & UX improvements', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });
    await execa(ffmpeg.path, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=25:d=1',
      '-f', 'lavfi', '-i', 'color=c=white:s=160x90:r=25:d=1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p',
      path.join(workDir, 'Launch Spot.mp4'),
    ]);
    // 6s solid video (no cuts) for zero-cut tip check.
    await execa(ffmpeg.path, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=25:d=6',
      '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p',
      path.join(workDir, 'Static Six.mp4'),
    ]);
  }, 60_000);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('rejects URLs with a helpful local-file message in both analyze and start', async () => {
    await expect(analyzeVideo('https://example.com/video.mp4', {}, { cwd: workDir })).rejects.toThrow(/only analyzes local video files, not URLs/);

    const cliRes = await runCli(['--json', 'start', 'https://youtu.be/abc', 'url-out']);
    expect(cliRes.exitCode).toBe(1);
    expect(JSON.parse(cliRes.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('Download the clip locally first') });
    expect(existsSync(path.join(workDir, 'url-out'))).toBe(false);
  });

  it('analyzes, scaffolds, and installs skills in one step into ./<slug> by default', async () => {
    const res = await runCli(['--json', 'start', 'Launch Spot.mp4', '--agents', 'claude', '--yes']);

    expect(res.exitCode, res.stderr).toBe(0);
    const parsed = startResultSchema.parse(JSON.parse(res.stdout));
    expect(parsed.directory).toBe('launch-spot');
    expect(parsed.installed).toBe(false);
    expect(parsed.reference.name).toBe('launch-spot');
    expect(parsed.project.composition.id).toBe('LaunchSpot');
    expect(parsed.init.agents.map((a) => a.id)).toEqual(['claude']);
    expect(parsed.prompt).toContain('Follow the bayaan-workflow skill.');
    expect(parsed.prompt).toContain('"launch-spot"');

    const rootEntries = await readdir(path.join(workDir, 'launch-spot'));
    expect(rootEntries).toEqual(expect.arrayContaining(['.bayaan', '.claude', '.gitignore', 'package.json', 'src']));
  });

  it('refuses a non-empty target directory without --force before creating .bayaan/', async () => {
    const dirty = path.join(workDir, 'occupied');
    await mkdir(dirty, { recursive: true });
    await writeFile(path.join(dirty, 'notes.txt'), 'keep me');

    const res = await runCli(['--json', 'start', 'Launch Spot.mp4', 'occupied', '--yes']);
    expect(res.exitCode).toBe(1);
    expect(JSON.parse(res.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('is not empty') });
    expect(existsSync(path.join(dirty, '.bayaan'))).toBe(false);
  });

  it('runs npm install inside the target directory when --install is passed', async () => {
    const target = path.join(workDir, 'with-install');
    let installCall: { file: string; args: readonly string[]; cwd?: string } | undefined;
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });

    const res = await startProject(
      'Launch Spot.mp4',
      'with-install',
      { agents: 'claude', yes: true, install: true },
      {
        cwd: workDir,
        resolve: { env: {}, findOnPath: () => undefined },
        exec: async (file, args, opts) => {
          if (args.includes('install')) {
            installCall = { file, args, cwd: opts?.cwd };
            return { exitCode: 0, stdout: 'installed', stderr: '' };
          }
          const r = await execa(file === 'ffmpeg' ? ffmpeg.path : file, [...args], { cwd: opts?.cwd, reject: false });
          return { exitCode: r.exitCode ?? 1, stdout: r.stdout, stderr: r.stderr };
        },
      },
    );

    expect(res.installed).toBe(true);
    expect(res.nextSteps).not.toContain('npm install');
    expect(installCall).toBeDefined();
    expect(installCall?.cwd).toBe(target);
    expect(installCall?.args).toContain('install');
  });

  it('prints a helpful threshold tip when analyze finds zero cuts on a longer clip', async () => {
    const lines: string[] = [];
    const out = createOutput({}, { stdout: { write: (s) => { lines.push(s); return true; } }, stderr: { write: () => true } });
    await runAnalyze(out, 'Static Six.mp4', { name: 'static-six' }, { cwd: workDir, resolve: { env: {}, findOnPath: () => undefined } });
    expect(lines.join('')).toContain('--scene-threshold 0.2');
  });
});

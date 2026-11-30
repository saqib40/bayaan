import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveFfmpeg, zoomMetaSchema, zoomResultSchema } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(packageDir, 'dist/cli.js');
const workDir = path.join(packageDir, '.test-tmp', 'zoom-integration');
const CUT_AT = 2;
const FPS = 30;

// Empty PATH hides any system ffmpeg so the bundled binaries are exercised, as in CI.
function runCli(args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, PATH: '', Path: '', BAYAAN_FFMPEG: '', BAYAAN_FFPROBE: '' };
  return execa(process.execPath, [cliPath, ...args], { cwd: workDir, env, extendEnv: false, reject: false });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('bayaan zoom (built CLI)', () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) throw new Error(`Built CLI not found at ${cliPath}; run \`npm run build\` first.`);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    const ffmpeg = await resolveFfmpeg({ env: {}, findOnPath: () => undefined });
    // 2s of moving test pattern, then a hard cut to solid blue at exactly CUT_AT seconds.
    const result = await execa(
      ffmpeg.path,
      [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=${FPS}:duration=${CUT_AT}`,
        '-f', 'lavfi', '-i', `color=c=blue:size=320x240:rate=${FPS}:duration=2`,
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p',
        '-c:v', 'mpeg4', '-q:v', '2',
        'cut clip.mp4',
      ],
      { cwd: workDir, reject: false },
    );
    expect(result.exitCode, result.stderr).toBe(0);
  }, 60_000);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('extracts the range at 30 fps with sheets, meta and an energy spike at the cut', async () => {
    const result = await runCli(['zoom', 'cut clip.mp4', '--from', '1.5', '--to', '2.5', '--fps', String(FPS), '--json']);

    expect(result.exitCode, result.stderr).toBe(0);
    const zoomResult = zoomResultSchema.parse(JSON.parse(result.stdout));
    expect(zoomResult.outDir).toBe(path.join(workDir, '.bayaan', 'zoom', '1.500-2.500@30'));
    expect(Math.abs(zoomResult.frameCount - (2.5 - 1.5) * FPS)).toBeLessThanOrEqual(1);

    const frames = await readdir(zoomResult.files.frames);
    expect(frames).toHaveLength(zoomResult.frameCount);
    expect(frames[0]).toBe('00001.500.jpg');
    expect(existsSync(zoomResult.files.motionSheet)).toBe(true);
    expect(existsSync(zoomResult.files.diffStrip)).toBe(true);

    const meta = zoomMetaSchema.parse(JSON.parse(await readFile(zoomResult.files.meta, 'utf8')));
    expect(meta.frameCount).toBe(zoomResult.frameCount);
    expect(meta.frames.map((frame) => path.basename(frame.file))).toEqual(frames);
    expect(meta.frames[0]?.energy).toBeNull();

    expect(zoomResult.peak).not.toBeNull();
    expect(Math.abs((zoomResult.peak?.timestamp ?? 0) - CUT_AT)).toBeLessThanOrEqual(1 / FPS + 1e-6);
    const others = meta.frames
      .filter((frame) => frame.index !== zoomResult.peak?.index && frame.energy !== null)
      .map((frame) => frame.energy as number);
    expect(zoomResult.peak?.energy ?? 0).toBeGreaterThan(5 * Math.max(median(others), 1));
  }, 60_000);

  it('exits 1 with a JSON error when the range runs past the end of the video', async () => {
    const result = await runCli(['--json', 'zoom', 'cut clip.mp4', '--from', '3', '--to', '9']);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, exitCode: 1, error: expect.stringMatching(/beyond the end/) });
  });
});

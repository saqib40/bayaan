import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertCompositionMatchesVideo,
  buildLoudnormFilter,
  buildPatchFilterComplex,
  exec,
  measureAudioLoudness,
  parseFrameRange,
  patchVideo,
  probeExactVideo,
  remuxAudio,
  resolveFfmpeg,
  resolveFfprobe,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let workDir: string;
let masterVideo: string;
let patchClip: string;
let replacementAudio: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'patch-remux-'));
  masterVideo = path.join(workDir, 'master.mp4');
  patchClip = path.join(workDir, 'patch-green.mp4');
  replacementAudio = path.join(workDir, 'new-audio.wav');

  const ffmpeg = await resolveFfmpeg();
  // 3s @ 25 fps = 75 frames: solid red video + quiet sine audio
  const m = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=25:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-af', 'volume=0.1',
    '-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    masterVideo,
  ]);
  if (m.exitCode !== 0) throw new Error(`master setup failed: ${m.stderr}`);

  // 1s @ 25 fps = 25 frames: solid green patch
  const p = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=green:s=160x120:r=25:d=1',
    '-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p',
    patchClip,
  ]);
  if (p.exitCode !== 0) throw new Error(`patch setup failed: ${p.stderr}`);

  // Hot 3s WAV audio (volume 1.0) to test loudnorm + alimiter level=disabled
  const a = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-af', 'volume=1.0',
    replacementAudio,
  ]);
  if (a.exitCode !== 0) throw new Error(`audio setup failed: ${a.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bayaan remux-audio and patch (#15)', () => {
  it('validates frame ranges, loudnorm level=disabled, filtergraphs, and composition mismatches', () => {
    expect(parseFrameRange('1734-2093')).toEqual({ start: 1734, end: 2093 });
    expect(() => parseFrameRange('10-5')).toThrow(/START must be <= END/);
    expect(() => parseFrameRange('bad')).toThrow(/START-END/);

    expect(buildLoudnormFilter(-14, -1.0)).toContain('level=disabled');
    expect(buildPatchFilterComplex(0, 24, 75)).toContain('trim=start_frame=25');
    expect(buildPatchFilterComplex(0, 24, 75)).not.toContain('trim=start_frame=0');
    expect(buildPatchFilterComplex(25, 49, 75)).toContain('concat=n=3');
    expect(buildPatchFilterComplex(50, 74, 75)).not.toContain('trim=start_frame=75');

    const videoInfo = { width: 1920, height: 1080, fps: 60, duration: 10, frameCount: 600, hasAudio: true };
    expect(() => assertCompositionMatchesVideo({ id: 'Main', fps: 60, width: 1280, height: 720, durationInFrames: 600 }, videoInfo, 'm.mp4')).toThrow(/Resolution mismatch/);
    expect(() => assertCompositionMatchesVideo({ id: 'Main', fps: 30, width: 1920, height: 1080, durationInFrames: 600 }, videoInfo, 'm.mp4')).toThrow(/Frame rate mismatch/);
    expect(assertCompositionMatchesVideo({ id: 'Main', fps: 60, width: 1920, height: 1080, durationInFrames: 590 }, videoInfo, 'm.mp4')).toHaveLength(1);
  });

  it('remuxes audio losslessly with loudnorm + safe true-peak limiter and matches frame count', async () => {
    const out = path.join(workDir, 'remuxed.mp4');
    const res = await remuxAudio(
      { video: masterVideo, audio: replacementAudio, out, loudnorm: '-14', truePeak: '-1.0' },
      { cwd: workDir },
    );
    expect(res.frameCountMatch).toBe(true);
    expect(res.frameCount).toBe(res.inputFrameCount);
    expect(res.loudnorm).toBe(-14);
    expect(res.truePeakDbfs).toBe(-1);

    const [ff, fp] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
    const loudness = await measureAudioLoudness({ ffmpeg: ff.path, ffprobe: fp.path, exec }, out, 1);
    expect(loudness.truePeakDbfs).not.toBeNull();
    expect(loudness.truePeakDbfs!).toBeLessThanOrEqual(-1);
    expect(res.measured?.truePeakDbfs).toBe(loudness.truePeakDbfs);
    expect(Math.abs(res.measured!.integratedLufs + 14)).toBeLessThanOrEqual(0.5);
  }, 30_000);

  it('does not replace the previous export if mastering cannot verify a silent track', async () => {
    const ffmpeg = await resolveFfmpeg();
    const silence = path.join(workDir, 'silence.wav');
    const out = path.join(workDir, 'existing.mp4');
    writeFileSync(out, 'previous export');
    const generated = await exec(ffmpeg.path, ['-f', 'lavfi', '-i', 'aevalsrc=0:s=48000:d=3', silence]);
    expect(generated.exitCode).toBe(0);
    await expect(remuxAudio({ video: masterVideo, audio: silence, out, loudnorm: '-14' })).rejects.toThrow(/verify/);
    expect(readFileSync(out, 'utf8')).toBe('previous export');
    expect(() => buildLoudnormFilter(-14, 1)).toThrow(/true peak/);
  }, 30_000);

  it('patches start, interior, and tail frame ranges accurately while keeping audio', async () => {
    const [ff, fp] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
    const tools = { ffmpeg: ff.path, ffprobe: fp.path, exec };
    const input = await probeExactVideo(tools, masterVideo);

    for (const [label, range] of [
      ['start', '0-24'],
      ['interior', '25-49'],
      ['tail', '50-74'],
    ] as const) {
      const out = path.join(workDir, `patched-${label}.mp4`);
      const res = await patchVideo(
        { video: masterVideo, patchVideo: patchClip, frames: range, out, keepAudio: true },
        { cwd: workDir },
      );
      expect(res.frameCount).toBe(input.frameCount);
      expect(res.frameCountMatch).toBe(true);
      expect(res.keepAudio).toBe(true);
      const probed = await probeExactVideo(tools, out);
      expect(probed.hasAudio).toBe(true);
    }

    await expect(
      patchVideo({ video: masterVideo, patchVideo: patchClip, frames: '60-90', out: path.join(workDir, 'bad.mp4') }, { cwd: workDir }),
    ).rejects.toThrow(/out of bounds/);
  }, 30_000);
});

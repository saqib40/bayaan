import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { beatsFileSchema } from '../src/analysis/beats.js';
import { detectMediaBeats, runBeats } from '../src/commands/beats.js';
import { parseBeatsJson } from '../src/commands/composite.js';
import {
  aggregateSubjectBboxes,
  computeSubjectBboxFromGrayFrame,
  generateCutout,
  selectSubjectBboxTimestamps,
} from '../src/commands/cutout.js';
import { exportOtio, runExportOtio } from '../src/commands/export.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { createExec } from '../src/ffmpeg/run.js';
import { createOutput } from '../src/output.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'bayaan-p7-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

/** Generates a crisp 120 BPM pulsed WAV (880 Hz bursts every 0.5s). */
async function makePulsed120BpmWav(ffmpeg: string, outPath: string, durationS = 4.0): Promise<void> {
  const exec = createExec();
  const res = await exec(ffmpeg, [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi',
    '-i', `aevalsrc=exprs='if(lt(mod(t,0.5),0.04),0.9*sin(2*PI*880*t)*exp(-40*mod(t,0.5)),0)':s=44100:d=${durationS}`,
    '-ac', '1',
    '-c:a', 'pcm_s16le',
    outPath,
  ]);
  if (res.exitCode !== 0) throw new Error(`makePulsed120BpmWav failed: ${res.stderr}`);
}

/** Generates a synthetic MP4 video with a 120 BPM pulsed audio track (or silent if withAudio=false). */
async function makePulsedVideoMp4(
  ffmpeg: string,
  outPath: string,
  options: { durationS?: number; withAudio?: boolean } = {},
): Promise<void> {
  const exec = createExec();
  const dur = options.durationS ?? 4.0;
  const withAudio = options.withAudio ?? true;
  const args = [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=navy:s=160x90:r=15:d=${dur}`,
    ...(withAudio
      ? [
          '-f', 'lavfi',
          '-i', `aevalsrc=exprs='if(lt(mod(t,0.5),0.04),0.9*sin(2*PI*880*t)*exp(-40*mod(t,0.5)),0)':s=44100:d=${dur}`,
        ]
      : []),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ...(withAudio ? ['-c:a', 'aac', '-b:a', '128k', '-shortest'] : ['-an']),
    outPath,
  ];
  const res = await exec(ffmpeg, args);
  if (res.exitCode !== 0) throw new Error(`makePulsedVideoMp4 failed: ${res.stderr}`);
}

async function makeSubjectOnBackdropMp4(
  ffmpeg: string,
  outFile: string,
  options: { width?: number; height?: number; fps?: number; durationS?: number; subjectHex: string; backdropHex: string },
): Promise<void> {
  const exec = createExec();
  const w = options.width ?? 160;
  const h = options.height ?? 90;
  const halfW = Math.floor(w / 2);
  const fps = options.fps ?? 15;
  const dur = options.durationS ?? 0.8;
  const res = await exec(ffmpeg, [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=${options.backdropHex}:s=${w}x${h}:r=${fps}:d=${dur}`,
    '-f', 'lavfi', '-i', `color=c=${options.subjectHex}:s=${halfW}x${h}:r=${fps}:d=${dur}`,
    '-filter_complex', '[0:v][1:v]overlay=0:0,format=yuv420p',
    '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeSubjectOnBackdropMp4 failed: ${res.stderr}`);
}

async function sampleRgbaPixel(
  ffmpeg: string,
  filePath: string,
  width: number,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(ffmpeg, [
    '-v', 'error',
    '-i', filePath,
    '-frames:v', '1',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-',
  ]);
  if (res.status !== 0) throw new Error(`sampleRgbaPixel failed: ${res.stderr.toString()}`);
  const offset = (y * width + x) * 4;
  return [
    res.stdout[offset] ?? -1,
    res.stdout[offset + 1] ?? -1,
    res.stdout[offset + 2] ?? -1,
    res.stdout[offset + 3] ?? -1,
  ];
}

function paintBoxGrayFrame(
  w: number,
  h: number,
  box: { x: number; y: number; width: number; height: number },
): Uint8Array {
  const buf = new Uint8Array(w * h);
  const x0 = Math.max(0, Math.round(box.x * w));
  const x1 = Math.min(w, Math.round((box.x + box.width) * w));
  const y0 = Math.max(0, Math.round(box.y * h));
  const y1 = Math.min(h, Math.round((box.y + box.height) * h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      buf[py * w + px] = 240;
    }
  }
  return buf;
}

describe('Phase 7 — Standalone bayaan beats command (bayaan-f5s.3)', () => {
  it('detects 120 BPM beats from a synthetic pulsed .wav, writes beats.json compatible with composite --snap-beats, and works on .mp4', async () => {
    const dir = await makeTempDir('bayaan-p7-beats-');
    const { path: ffmpeg } = await resolveFfmpeg();
    const wavPath = path.join(dir, 'click-120bpm.wav');
    const mp4Path = path.join(dir, 'clip-120bpm.mp4');
    const silentMp4Path = path.join(dir, 'silent.mp4');

    await Promise.all([
      makePulsed120BpmWav(ffmpeg, wavPath, 4.0),
      makePulsedVideoMp4(ffmpeg, mp4Path, { durationS: 4.0, withAudio: true }),
      makePulsedVideoMp4(ffmpeg, silentMp4Path, { durationS: 0.6, withAudio: false }),
    ]);

    // 1. Audio-only .wav with --out .bayaan/beats.json
    const wavRes = await detectMediaBeats(
      wavPath,
      { out: '.bayaan/beats.json', project: dir },
      { cwd: dir },
    );
    expect(wavRes.ok).toBe(true);
    expect(wavRes.out).toBe('.bayaan/beats.json');
    expect(wavRes.beatCount).toBe(wavRes.beats.length);
    expect(wavRes.beatCount).toBeGreaterThanOrEqual(6);
    expect(wavRes.bpm).not.toBeNull();
    expect(wavRes.bpm!).toBeGreaterThanOrEqual(115);
    expect(wavRes.bpm!).toBeLessThanOrEqual(125);
    expect(wavRes.beats[0]).toMatchObject({ time: expect.any(Number), strength: expect.any(Number) });

    // Written file must satisfy BOTH beatsFileSchema and parseBeatsJson (composite --snap-beats)!
    const writtenRaw = JSON.parse(await readFile(path.join(dir, '.bayaan', 'beats.json'), 'utf8')) as unknown;
    const validatedBeatsFile = beatsFileSchema.parse(writtenRaw);
    expect(validatedBeatsFile.bpm).toBe(wavRes.bpm);
    expect(validatedBeatsFile.beats.length).toBe(wavRes.beatCount);
    const snapPoints = parseBeatsJson(writtenRaw);
    expect(snapPoints.length).toBe(wavRes.beatCount);

    // 2. Video .mp4 WITHOUT --out (stdout JSON / return only)
    const mp4Res = await detectMediaBeats(mp4Path, { project: dir }, { cwd: dir });
    expect(mp4Res.ok).toBe(true);
    expect(mp4Res.out).toBeUndefined();
    expect(mp4Res.beatCount).toBeGreaterThanOrEqual(6);
    expect(mp4Res.bpm).not.toBeNull();
    expect(mp4Res.bpm!).toBeGreaterThanOrEqual(115);
    expect(mp4Res.bpm!).toBeLessThanOrEqual(125);

    // 3. Error branches: missing file, silent video (no audio stream), path escape, symlink target
    await expect(detectMediaBeats('does-not-exist.wav', { project: dir }, { cwd: dir })).rejects.toThrow(
      /Media file not found/,
    );
    await expect(detectMediaBeats(silentMp4Path, { project: dir }, { cwd: dir })).rejects.toThrow(
      /no audio stream/i,
    );
    await expect(
      detectMediaBeats(wavPath, { out: '../outside.json', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/inside the project directory/);

    const externalTarget = path.join(dir, 'real-target.json');
    await writeFile(externalTarget, '{}', 'utf8');
    const symOut = path.join(dir, 'link-beats.json');
    await symlink(externalTarget, symOut);
    await expect(
      detectMediaBeats(wavPath, { out: 'link-beats.json', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/symbolic link/i);

    // 4. runBeats CLI helper smoke test
    const infoLines: string[] = [];
    const output = createOutput({ json: false });
    output.info = (msg: string) => infoLines.push(msg);
    const code = await runBeats(wavPath, { out: 'out/summary-beats.json', project: dir }, output, { cwd: dir });
    expect(code).toBe(0);
    expect(infoLines.some((l) => l.includes('BPM') && l.includes('out/summary-beats.json'))).toBe(true);
  });
});

describe('Phase 7 — Multi-frame subjectBbox with horizontal tracking/scale & safeZone hints (bayaan-f5s.4)', () => {
  it('selects 3 timestamps for normal clips and falls back to 1 frame for < 0.3s clips', () => {
    expect(selectSubjectBboxTimestamps(2.0)).toEqual([0.5, 1, 1.5]);
    expect(selectSubjectBboxTimestamps(0.25)).toEqual([0.125]);
    expect(selectSubjectBboxTimestamps(0.08)).toEqual([0]);
  });

  it('computes centerX, suggestedScale, suggestedTracking, and safeZone for close-up, headroom, left-biased, and right-biased subjects', () => {
    const w = 160;
    const h = 90;

    // 1. Centered close-up speaker (wide, tight headroom headTopY < 0.15, occupies middle horizontal third)
    const closeupBuf = paintBoxGrayFrame(w, h, { x: 0.2, y: 0.08, width: 0.6, height: 0.92 });
    const closeup = computeSubjectBboxFromGrayFrame(closeupBuf, w, h, 1080)!;
    expect(closeup.centerX).toBeCloseTo(0.5, 2);
    expect(closeup.suggestedScale).toBeGreaterThanOrEqual(0.75);
    expect(closeup.suggestedScale).toBeLessThan(0.95);
    expect(closeup.suggestedTracking).toBeGreaterThan(1.25);
    expect(closeup.suggestedTracking).toBeLessThanOrEqual(1.6);
    expect(closeup.safeZone).toBe('bottom');

    // 2. Distant subject with generous headroom (headTopY >= 0.25)
    const headroomBuf = paintBoxGrayFrame(w, h, { x: 0.375, y: 0.3, width: 0.25, height: 0.6 });
    const headroom = computeSubjectBboxFromGrayFrame(headroomBuf, w, h, 1080)!;
    expect(headroom.centerX).toBeCloseTo(0.5, 2);
    expect(headroom.suggestedScale).toBeGreaterThan(1.0);
    expect(headroom.suggestedScale).toBeLessThanOrEqual(1.35);
    expect(headroom.safeZone).toBe('top');

    // 3. Left-biased subject with tight headroom -> open space on 'right', standard tracking 1.0
    const leftSubjBuf = paintBoxGrayFrame(w, h, { x: 0.05, y: 0.1, width: 0.3, height: 0.85 });
    const leftSubj = computeSubjectBboxFromGrayFrame(leftSubjBuf, w, h, 1080)!;
    expect(leftSubj.centerX).toBeLessThan(0.45);
    expect(leftSubj.suggestedTracking).toBe(1.0);
    expect(leftSubj.safeZone).toBe('right');

    // 4. Right-biased subject with tight headroom -> open space on 'left', standard tracking 1.0
    const rightSubjBuf = paintBoxGrayFrame(w, h, { x: 0.65, y: 0.1, width: 0.3, height: 0.85 });
    const rightSubj = computeSubjectBboxFromGrayFrame(rightSubjBuf, w, h, 1080)!;
    expect(rightSubj.centerX).toBeGreaterThan(0.55);
    expect(rightSubj.suggestedTracking).toBe(1.0);
    expect(rightSubj.safeZone).toBe('left');
  });

  it('aggregates 3 multi-frame samples via median envelope so a single outlier frame does not misframe the subject', () => {
    const w = 160;
    const h = 90;
    const normalA = computeSubjectBboxFromGrayFrame(
      paintBoxGrayFrame(w, h, { x: 0.3, y: 0.15, width: 0.4, height: 0.8 }),
      w,
      h,
      1080,
    )!;
    const normalB = computeSubjectBboxFromGrayFrame(
      paintBoxGrayFrame(w, h, { x: 0.32, y: 0.16, width: 0.38, height: 0.8 }),
      w,
      h,
      1080,
    )!;
    const outlier = computeSubjectBboxFromGrayFrame(
      paintBoxGrayFrame(w, h, { x: 0.02, y: 0.02, width: 0.15, height: 0.3 }),
      w,
      h,
      1080,
    )!;

    const agg = aggregateSubjectBboxes([outlier, normalA, normalB], 1080)!;
    expect(agg.x).toBeCloseTo(0.3, 2);
    expect(agg.width).toBeCloseTo(0.4, 2);
    expect(agg.headTopY).toBeCloseTo(14 / 90, 3);
    expect(agg.centerX).toBeCloseTo(0.5, 2);
    expect(agg.suggestedTracking).toBeGreaterThan(1.2);
  });

  it('emits multi-frame subjectBbox with centerX, suggestedScale, suggestedTracking, and safeZone on real FFmpeg moving-subject cutout', async () => {
    const dir = await makeTempDir('bayaan-p7-cutout-');
    const { path: ffmpeg } = await resolveFfmpeg();
    const exec = createExec();
    const src = path.join(dir, 'moving-closeup.mp4');

    // 1.2s clip: subject sits wide in center for t < 0.75s and shifts slightly right by 0.9s (still close-up centered overall).
    const res = await exec(ffmpeg, [
      '-v', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=1.2:r=15',
      '-vf',
      "drawbox=x=28:y=6:w=100:h=82:color=white:t=fill:enable='lt(t,0.75)'," +
        "drawbox=x=34:y=8:w=96:h=80:color=white:t=fill:enable='gte(t,0.75)'",
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', src,
    ]);
    expect(res.exitCode).toBe(0);

    const out = await generateCutout(
      src,
      {
        project: dir,
        backend: 'luma',
        lumaThreshold: '0.0',
        lumaTolerance: '0.25',
        out: 'matte.mp4',
      },
      { cwd: dir },
    );

    expect(out.subjectBbox).not.toBeNull();
    expect(out.subjectBbox!.centerX).toBeGreaterThan(0.42);
    expect(out.subjectBbox!.centerX).toBeLessThan(0.58);
    expect(out.subjectBbox!.suggestedScale).toBeGreaterThanOrEqual(0.75);
    expect(out.subjectBbox!.suggestedScale).toBeLessThan(0.95);
    expect(out.subjectBbox!.suggestedTracking).toBeGreaterThan(1.25);
    expect(out.subjectBbox!.suggestedTracking).toBeLessThanOrEqual(1.6);
    expect(out.subjectBbox!.safeZone).toBe('bottom');
  });
});

describe('Phase 7 — Turnkey exportOtio --bake-mattes (bayaan-f5s.4)', () => {
  it('bakes ProRes 4444 yuva444p10le alpha .mov clips respecting matte.invert & matte.inS, clears warnings, and updates .otio references', async () => {
    const dir = await makeTempDir('bayaan-p7-otio-');
    const { path: ffmpeg } = await resolveFfmpeg();
    const { path: ffprobe } = await resolveFfprobe();
    const exec = createExec();

    const speaker = path.join(dir, 'speaker.mp4');
    await makeSubjectOnBackdropMp4(ffmpeg, speaker, {
      width: 160,
      height: 90,
      fps: 15,
      durationS: 0.8,
      subjectHex: '0xFF0000',
      backdropHex: '0x00FF00',
    });

    await generateCutout(
      speaker,
      { out: 'matte.mp4', backend: 'chroma', keyColor: 'green', project: dir },
      { cwd: dir },
    );

    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        version: 1,
        name: 'matte-bake-test',
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.8 }],
        overlays: [
          {
            id: 'fg_subject',
            src: 'speaker.mp4',
            atS: 0,
            inS: 0.1,
            durationS: 0.4,
            matte: { src: 'matte.mp4', inS: 0.1 },
          },
          {
            id: 'fg_inverted',
            src: 'speaker.mp4',
            atS: 0.4,
            inS: 0.2,
            durationS: 0.4,
            matte: { src: 'matte.mp4', inS: 0.2, invert: true },
          },
        ],
      }),
      'utf8',
    );

    // 1. Default behavior (bakeMattes omitted) preserves metadata warning
    const defaultRes = await exportOtio(
      { edit: '.bayaan/edit.json', out: 'out/default.otio', project: dir },
      { cwd: dir },
    );
    expect(defaultRes.warnings).toHaveLength(1);
    expect(defaultRes.warnings![0]).toMatch(/metadata\.bayaan\.matte/);
    expect(defaultRes.bakedMattes).toBeUndefined();

    // 2. Turnkey bakeMattes: true
    const bakedRes = await exportOtio(
      { edit: '.bayaan/edit.json', out: 'out/turnkey.otio', bakeMattes: true, project: dir },
      { cwd: dir },
    );
    expect(bakedRes.ok).toBe(true);
    expect(bakedRes.warnings).toBeUndefined();
    expect(bakedRes.bakedMattes).toEqual([
      { overlayId: 'fg_subject', src: 'out/turnkey-mattes/fg_subject.mov' },
      { overlayId: 'fg_inverted', src: 'out/turnkey-mattes/fg_inverted.mov' },
    ]);

    const fgMov = path.join(dir, 'out/turnkey-mattes/fg_subject.mov');
    const invMov = path.join(dir, 'out/turnkey-mattes/fg_inverted.mov');
    expect((await stat(fgMov)).size).toBeGreaterThan(0);
    expect((await stat(invMov)).size).toBeGreaterThan(0);

    // Probe baked .mov via ffprobe -> must be ProRes 4444 yuva444p10le!
    const probeRes = await exec(ffprobe, [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,pix_fmt',
      '-print_format', 'json',
      fgMov,
    ]);
    expect(probeRes.exitCode).toBe(0);
    const stream = (JSON.parse(probeRes.stdout) as { streams: Array<{ codec_name: string; pix_fmt: string }> }).streams[0];
    expect(stream?.codec_name).toBe('prores');
    // FFmpeg encodes ProRes 4444 with -pix_fmt yuva444p10le; ffprobe reports yuva444p10le (FFmpeg 4) or yuva444p12le (FFmpeg 5+).
    expect(stream?.pix_fmt).toMatch(/^yuva444p(10|12)le$/);

    // Verify genuine RGBA alpha pixels on normal and inverted baked clips!
    const fgLeft = await sampleRgbaPixel(ffmpeg, fgMov, 160, 40, 45);
    const fgRight = await sampleRgbaPixel(ffmpeg, fgMov, 160, 120, 45);
    expect(fgLeft[3]).toBeGreaterThanOrEqual(245);
    expect(fgRight[3]).toBeLessThanOrEqual(10);

    const invLeft = await sampleRgbaPixel(ffmpeg, invMov, 160, 40, 45);
    const invRight = await sampleRgbaPixel(ffmpeg, invMov, 160, 120, 45);
    expect(invLeft[3]).toBeLessThanOrEqual(10);
    expect(invRight[3]).toBeGreaterThanOrEqual(245);

    // Verify exported .otio points to the baked .mov files, resets source_range start to 0, and drops metadata.bayaan.matte
    const otioDoc = JSON.parse(await readFile(path.join(dir, 'out/turnkey.otio'), 'utf8')) as {
      tracks: { children: Array<{ name: string; children: Array<Record<string, unknown>> }> };
    };
    const v2Track = otioDoc.tracks.children.find((t) => t.name === 'V2 Overlay');
    expect(v2Track).toBeDefined();
    const clips = v2Track!.children.filter((c) => c.OTIO_SCHEMA === 'Clip.1');
    expect(clips).toHaveLength(2);

    const clip1 = clips[0] as {
      name: string;
      media_reference: { target_url: string };
      source_range: { start_time: { value: number } };
      metadata: { bayaan: Record<string, unknown> };
    };
    const clip2 = clips[1] as typeof clip1;
    expect(clip1.name).toBe('fg_subject');
    expect(clip1.media_reference.target_url).toContain('turnkey-mattes/fg_subject.mov');
    expect(clip1.source_range.start_time.value).toBe(0);
    expect(clip1.metadata.bayaan.matte).toBeUndefined();

    expect(clip2.name).toBe('fg_inverted');
    expect(clip2.media_reference.target_url).toContain('turnkey-mattes/fg_inverted.mov');
    expect(clip2.source_range.start_time.value).toBe(0);
    expect(clip2.metadata.bayaan.matte).toBeUndefined();

    // 3. Relative paths + runExportOtio smoke test
    const infoLines: string[] = [];
    const output = createOutput({ json: false });
    output.info = (msg: string) => infoLines.push(msg);
    const code = await runExportOtio(
      { edit: '.bayaan/edit.json', out: 'out/rel.otio', relativePaths: true, bakeMattes: true, project: dir },
      output,
      { cwd: dir },
    );
    expect(code).toBe(0);
    expect(infoLines.some((l) => l.includes('2 baked ProRes 4444 matte(s)'))).toBe(true);
    const relOtio = await readFile(path.join(dir, 'out/rel.otio'), 'utf8');
    expect(relOtio).toContain('"target_url": "out/rel-mattes/fg_subject.mov"');

    // 4. Symlink safety on <outStem>-mattes directory
    const outsideDir = await makeTempDir('bayaan-p7-ext-');
    await symlink(outsideDir, path.join(dir, 'out/sym-mattes'));
    await expect(
      exportOtio(
        { edit: '.bayaan/edit.json', out: 'out/sym.otio', bakeMattes: true, project: dir },
        { cwd: dir },
      ),
    ).rejects.toThrow(/symbolic link/i);

    // 5. No matted overlays + bakeMattes: true -> no -mattes dir created, no warnings
    await writeFile(
      path.join(dir, '.bayaan', 'edit-plain.json'),
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.5 }],
        overlays: [],
      }),
      'utf8',
    );
    const plainRes = await exportOtio(
      { edit: '.bayaan/edit-plain.json', out: 'out/plain.otio', bakeMattes: true, project: dir },
      { cwd: dir },
    );
    expect(plainRes.warnings).toBeUndefined();
    expect(plainRes.bakedMattes).toBeUndefined();
    await expect(stat(path.join(dir, 'out/plain-mattes'))).rejects.toThrow();
  });
});

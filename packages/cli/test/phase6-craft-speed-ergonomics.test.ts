import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BLENDER_VFX_DRIVER_SCRIPT,
  buildAudio,
  buildCompositeFilterGraph,
  buildMltXml,
  compositeEdit,
  computeSubjectBboxFromGrayFrame,
  editGraphToAudioTimeline,
  generateCutout,
  parseBeatsJson,
  renderVfx,
  resolveEditGraph,
  snapEditCutsToBeats,
} from '../src/index.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { createExec } from '../src/ffmpeg/run.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function makeColorVideo(
  outPath: string,
  options: { color?: string; width?: number; height?: number; fps?: number; duration?: number; withAudio?: boolean } = {},
) {
  const ffmpeg = await resolveFfmpeg();
  const exec = createExec();
  const w = options.width ?? 160;
  const h = options.height ?? 90;
  const fps = options.fps ?? 25;
  const dur = options.duration ?? 1.0;
  const color = options.color ?? 'blue';
  const args = [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}:d=${dur}:r=${fps}`,
    ...(options.withAudio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`] : []),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ...(options.withAudio ? ['-c:a', 'aac', '-shortest'] : ['-an']),
    outPath,
  ];
  const res = await exec(ffmpeg.path, args);
  if (res.exitCode !== 0) throw new Error(`ffmpeg fixture failed: ${res.stderr}`);
}

async function makeToneWav(outPath: string, duration = 3.0) {
  const ffmpeg = await resolveFfmpeg();
  const exec = createExec();
  const res = await exec(ffmpeg.path, [
    '-v', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=220:duration=${duration}`,
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
    outPath,
  ]);
  if (res.exitCode !== 0) throw new Error(`wav fixture failed: ${res.stderr}`);
}

describe('Phase 6 — Blender preset craft, --draft & VFX cache (bayaan-5c4.1)', () => {
  it('passes --font, --material, --scale, --y-offset, --framing, --lighting, and --draft into job config and reuses --cache', async () => {
    const dir = await makeTempDir('bayaan-p6-vfx-');
    await mkdir(path.join(dir, 'fonts'), { recursive: true });
    await mkdir(path.join(dir, 'out'), { recursive: true });
    const fontFile = path.join(dir, 'fonts', 'custom.ttf');
    await writeFile(fontFile, 'fake-ttf-bytes', 'utf8');
    const fakeBlender = path.join(dir, 'fake-blender');
    await writeFile(fakeBlender, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(fakeBlender, 0o755);

    const ffmpeg = await resolveFfmpeg();
    const realExec = createExec();
    let blenderCalls = 0;
    const capturedConfigs: Array<Record<string, unknown>> = [];

    const mockExec: typeof realExec = async (file, args, opts) => {
      if (file === fakeBlender) {
        if (args.includes('--version')) {
          return { exitCode: 0, stdout: 'Blender 5.0.1\n', stderr: '' };
        }
        blenderCalls++;
        const cfgIdx = args.indexOf('--bayaan-config');
        const cfgPath = args[cfgIdx + 1]!;
        const cfg = JSON.parse(await readFile(cfgPath, 'utf8')) as Record<string, unknown>;
        capturedConfigs.push(cfg);
        const framesDir = String(cfg.framesDir);
        const start = Number(cfg.frameStart);
        const end = Number(cfg.frameEnd);
        for (let f = start; f <= end; f++) {
          const png = path.join(framesDir, `frame_${String(f).padStart(6, '0')}.png`);
          await realExec(ffmpeg.path, [
            '-v', 'error', '-nostdin', '-y',
            '-f', 'lavfi', '-i', `color=c=cyan:s=${cfg.width}x${cfg.height}:d=0.04:r=25`,
            '-frames:v', '1', png,
          ]);
        }
        return { exitCode: 0, stdout: 'Rendered mock frames', stderr: '' };
      }
      return realExec(file, args, opts);
    };

    const first = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'NOOR (1)',
        font: 'fonts/custom.ttf',
        material: 'light',
        scale: '1.15',
        yOffset: '0.45',
        draft: true,
        cache: true,
        width: '160',
        height: '90',
        fps: '25',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/title-a.mp4',
      },
      {
        cwd: dir,
        exec: mockExec,
        env: { ...process.env, BAYAAN_BLENDER: fakeBlender },
        engineDetect: { env: { BAYAAN_BLENDER: fakeBlender } },
      },
    );

    const lastConfig = capturedConfigs[0];
    expect(first.cached).toBe(false);
    expect(blenderCalls).toBe(1);
    expect(lastConfig?.fontPath).toBe(fontFile);
    expect(lastConfig?.material).toBe('light');
    expect(lastConfig?.textScale).toBe(1.15);
    expect(lastConfig?.yOffset).toBe(0.45);
    expect(lastConfig?.draft).toBe(true);
    expect(lastConfig?.samples).toBe(8);

    // Second render with identical options + --cache must hit .bayaan/cache/vfx without invoking Blender again.
    const second = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'NOOR (1)',
        font: 'fonts/custom.ttf',
        material: 'light',
        scale: '1.15',
        yOffset: '0.45',
        draft: true,
        cache: true,
        width: '160',
        height: '90',
        fps: '25',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/title-b.mp4',
      },
      {
        cwd: dir,
        exec: mockExec,
        env: { ...process.env, BAYAAN_BLENDER: fakeBlender },
        engineDetect: { env: { BAYAAN_BLENDER: fakeBlender } },
      },
    );

    expect(second.cached).toBe(true);
    expect(blenderCalls).toBe(1);
    expect((await stat(path.join(dir, 'out', 'title-b.mp4'))).size).toBeGreaterThan(0);

    // Verify device-stage framing/lighting fields are forwarded and driver script references them cleanly.
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('framing == "macro"');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('lighting == "bright"');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('material_preset == "light"');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('use_adaptive_sampling');
  });

  it('rejects unsupported font file extensions on --font', async () => {
    const dir = await makeTempDir('bayaan-p6-font-');
    await writeFile(path.join(dir, 'not-a-font.txt'), 'hi', 'utf8');
    await expect(
      renderVfx(
        { project: dir, preset: 'title-3d', font: 'not-a-font.txt', out: 'out.mp4' },
        { cwd: dir },
      ),
    ).rejects.toThrow(/--font must be a \.ttf, \.otf, \.woff, or \.woff2/i);
  });
});

describe('Phase 6 — cutout subjectBbox telemetry (bayaan-5c4.2)', () => {
  it('computes normalized foreground bbox and behind-subject placement hints from a grayscale frame', () => {
    const w = 160;
    const h = 90;
    const buf = new Uint8Array(w * h);
    // Paint a centered subject spanning x:[48..111], y:[18..89] (head near top 20%).
    for (let y = 18; y < 90; y++) {
      for (let x = 48; x < 112; x++) {
        buf[y * w + x] = 240;
      }
    }
    const bbox = computeSubjectBboxFromGrayFrame(buf, w, h, 720);
    expect(bbox).not.toBeNull();
    expect(bbox!.x).toBeCloseTo(48 / 160, 3);
    expect(bbox!.y).toBeCloseTo(18 / 90, 3);
    expect(bbox!.width).toBeCloseTo(64 / 160, 3);
    expect(bbox!.height).toBeCloseTo(72 / 90, 3);
    expect(bbox!.headTopY).toBe(bbox!.y);
    expect(bbox!.suggestedTextY).toBeGreaterThanOrEqual(58);
    expect(bbox!.suggestedTextY).toBeLessThanOrEqual(305);
    expect(bbox!.suggestedBlenderYOffset).toBeGreaterThan(0);
  });

  it('emits subjectBbox on real luma cutout execution', async () => {
    const dir = await makeTempDir('bayaan-p6-cutout-');
    const src = path.join(dir, 'subject.mp4');
    const ffmpeg = await resolveFfmpeg();
    const exec = createExec();
    // White centered box on black background so luma key produces a deterministic subject bbox.
    const res = await exec(ffmpeg.path, [
      '-v', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=0.4:r=15',
      '-vf', 'drawbox=x=50:y=20:w=60:h=65:color=white:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', src,
    ]);
    expect(res.exitCode).toBe(0);

    const out = await generateCutout(src, {
      project: dir,
      backend: 'luma',
      lumaThreshold: '0.0',
      lumaTolerance: '0.25',
      out: 'matte.mp4',
    }, { cwd: dir });

    expect(out.subjectBbox).not.toBeNull();
    expect(out.subjectBbox!.x).toBeGreaterThan(0.25);
    expect(out.subjectBbox!.x).toBeLessThan(0.38);
    expect(out.subjectBbox!.coverage).toBeGreaterThan(0.2);
    expect(out.subjectBbox!.coverage).toBeLessThan(0.4);
  });
});

describe('Phase 6 — edit.json speed/loop & --snap-beats (bayaan-5c4.3)', () => {
  it('supports clip speed, clip loop, overlay speed, MLT timewarp XML, and beat snapping', async () => {
    const dir = await makeTempDir('bayaan-p6-edit-');
    const c1 = path.join(dir, 'c1.mp4');
    const c2 = path.join(dir, 'c2.mp4');
    await makeColorVideo(c1, { color: 'red', duration: 0.6, fps: 25, withAudio: true });
    await makeColorVideo(c2, { color: 'green', duration: 2.0, fps: 25, withAudio: true });

    const edit = await resolveEditGraph(
      {
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          // 0.6s clip slowed to 0.5x fills 1.2s without manual setpts glue
          { id: 'slow-clip', src: 'c1.mp4', durationS: 1.2, speed: 0.5 },
          // 0.6s clip looped fills 1.8s cleanly
          { id: 'loop-clip', src: 'c1.mp4', durationS: 1.8, loop: true },
          { id: 'normal-clip', src: 'c2.mp4', durationS: 1.0 },
        ],
      },
      dir,
    );

    expect(edit.durationS).toBeCloseTo(4.0, 3);
    expect(edit.clips[0]!.outS).toBeCloseTo(0.6, 3);
    expect(edit.clips[0]!.speed).toBe(0.5);
    expect(edit.clips[1]!.loop).toBe(true);

    const graph = buildCompositeFilterGraph(edit, { hasXfade: true, clipHasAudio: [true, true, true] });
    expect(graph.filterComplex).toContain('setpts=(PTS-STARTPTS)/0.5');
    expect(graph.filterComplex).toContain('atempo=0.5');
    expect(graph.inputArgs).toContain('-stream_loop');

    // MLT XML emits timewarp for slow-clip
    const mltXml = buildMltXml(edit);
    expect(mltXml).toContain('<property name="mlt_service">timewarp</property>');
    expect(mltXml).toContain('0.5:');

    // Pure beat-snap test: cut at 1.2s snaps to strong beat at 1.05s -> quantized to 1.04s @ 25fps, cut at 3.0s snaps to 3.2s
    const beats = parseBeatsJson({
      beats: [
        { time: 1.05, strength: 0.95 },
        { time: 1.18, strength: 0.25 },
        { time: 3.2, strength: 0.88 },
      ],
    });
    const snapped = snapEditCutsToBeats(edit, beats, {
      toleranceS: 0.35,
      clipSourceDurations: [0.6, 0.6, 2.0],
    });
    expect(snapped.snappedCuts).toHaveLength(2);
    expect(snapped.snappedCuts[0]!.snappedS).toBe(1.04);
    expect(snapped.snappedCuts[1]!.snappedS).toBe(3.2);
    expect(snapped.edit.clips[0]!.durationS).toBeCloseTo(1.04, 3);

    // End-to-end real FFmpeg composite with speed + loop + --snap-beats!
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'slow-clip', src: 'c1.mp4', durationS: 1.2, speed: 0.5 },
          { id: 'loop-clip', src: 'c1.mp4', durationS: 1.8, loop: true },
        ],
      }),
      'utf8',
    );
    await writeFile(
      path.join(dir, '.bayaan', 'beats.json'),
      JSON.stringify({ beats: [{ time: 1.04, strength: 0.92 }] }),
      'utf8',
    );

    const comp = await compositeEdit(
      {
        project: dir,
        engine: 'ffmpeg',
        snapBeats: '.bayaan/beats.json',
        snapTolerance: '0.35',
        out: 'out.mp4',
      },
      { cwd: dir },
    );

    expect(comp.ok).toBe(true);
    expect(comp.snappedCuts).toHaveLength(1);
    expect(comp.snappedCuts![0]!.snappedS).toBe(1.04);
    expect(comp.duration).toBeGreaterThan(2.8);
    expect(comp.duration).toBeLessThan(3.2);
    const ffprobe = await resolveFfprobe();
    expect(ffprobe.path).toBeTruthy();
  });
});

describe('Phase 6 — footage-first bayaan audio build --edit (bayaan-5c4.4)', () => {
  it('builds mastered score, SFX, and -14 LUFS mix from .bayaan/edit.json without src/timeline.ts', async () => {
    const dir = await makeTempDir('bayaan-p6-audio-');
    await mkdir(path.join(dir, '.bayaan'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await makeColorVideo(path.join(dir, 'media', 'shot1.mp4'), { duration: 1.5, fps: 25 });
    await makeColorVideo(path.join(dir, 'media', 'shot2.mp4'), { duration: 1.5, fps: 25 });
    await makeToneWav(path.join(dir, 'media', 'bed.wav'), 4.0);

    await writeFile(
      path.join(dir, '.bayaan', 'edit.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'act1', src: 'media/shot1.mp4', durationS: 1.5 },
          { id: 'act2', src: 'media/shot2.mp4', durationS: 1.5 },
        ],
      }),
      'utf8',
    );

    const resolved = await resolveEditGraph(
      JSON.parse(await readFile(path.join(dir, '.bayaan', 'edit.json'), 'utf8')),
      dir,
    );
    const tl = editGraphToAudioTimeline(resolved);
    expect(tl.fps).toBe(25);
    expect(tl.durationInFrames).toBe(75);
    expect(tl.ranges.get('act1')).toEqual({ from: 0, durationInFrames: 38 });
    expect(tl.ranges.get('act2')).toEqual({ from: 38, durationInFrames: 37 });

    await writeFile(
      path.join(dir, '.bayaan', 'audio.json'),
      JSON.stringify({
        music: {
          src: 'media/bed.wav',
          sections: [
            { act: 'act1', srcStart: 0, gain: 0.5 },
            { act: 'act2', srcStart: 1.5, gain: 0.7 },
          ],
        },
        sfx: [
          { type: 'sub_hit', at: 'act2.start', gain: 0.4 },
        ],
        master: { targetLufs: -14, truePeakDb: -1.5 },
      }),
      'utf8',
    );

    // Explicit --edit .bayaan/edit.json (zero Remotion files in project!)
    const built = await buildAudio('.bayaan/audio.json', dir, { edit: '.bayaan/edit.json' });
    expect(built.ok).toBe(true);
    expect(built.sections).toHaveLength(2);
    expect(built.measured).toBeDefined();
    expect((await stat(path.join(dir, 'public/audio/mix.wav'))).size).toBeGreaterThan(0);

    // Dissolve overlap regression: transitionIn dissolves must produce contiguous, non-overlapping score sections
    await writeFile(
      path.join(dir, '.bayaan', 'edit-dissolve.json'),
      JSON.stringify({
        width: 160,
        height: 90,
        fps: 25,
        clips: [
          { id: 'act1', src: 'media/shot1.mp4', durationS: 1.5 },
          { id: 'act2', src: 'media/shot2.mp4', durationS: 1.5, transitionIn: { type: 'dissolve', durationS: 0.4 } },
        ],
      }),
      'utf8',
    );
    const dissolveResolved = await resolveEditGraph(
      JSON.parse(await readFile(path.join(dir, '.bayaan', 'edit-dissolve.json'), 'utf8')),
      dir,
    );
    const dissolveTl = editGraphToAudioTimeline(dissolveResolved);
    expect(dissolveTl.durationInFrames).toBe(65); // (1.5 + 1.5 - 0.4) * 25
    expect(dissolveTl.ranges.get('act1')).toEqual({ from: 0, durationInFrames: 28 }); // [0, 1.1s)
    expect(dissolveTl.ranges.get('act2')).toEqual({ from: 28, durationInFrames: 37 }); // [1.1s, 2.6s)
    const builtDissolve = await buildAudio('.bayaan/audio.json', dir, { edit: '.bayaan/edit-dissolve.json' });
    expect(builtDissolve.ok).toBe(true);
    expect(builtDissolve.sections).toHaveLength(2);

    // Automatic fallback when src/timeline.ts does not exist and .bayaan/edit.json does exist
    const autoBuilt = await buildAudio('.bayaan/audio.json', dir);
    expect(autoBuilt.ok).toBe(true);
    expect(autoBuilt.sections).toHaveLength(2);
  });
});

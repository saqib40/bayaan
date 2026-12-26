import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCompositeFilterGraph, compositeEdit, compositeResultSchema } from '../src/commands/composite.js';
import { collectDoctorReport } from '../src/commands/doctor.js';
import { exportMlt, exportMltResultSchema, exportOtio, exportOtioResultSchema } from '../src/commands/export.js';
import { overlayRenderArgs, renderOverlay } from '../src/commands/render-overlay.js';
import { buildMltXml } from '../src/edit/mlt.js';
import { buildOtioTimeline } from '../src/edit/otio.js';
import { loadEditGraph, resolveEditGraph } from '../src/edit/schema.js';
import { detectEngines, detectMelt } from '../src/engines/detect.js';
import { MissingDependencyError } from '../src/errors.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { exec } from '../src/ffmpeg/run.js';
import { probeMedia } from '../src/media/probe.js';
import { createOutput } from '../src/output.js';

async function samplePixelRgb(
  ffmpeg: string,
  videoPath: string,
  timeS: number,
  x: number,
  y: number,
  tempDir: string,
): Promise<[number, number, number]> {
  const rawPath = path.join(tempDir, `px-${Date.now()}-${Math.random().toString(16).slice(2)}.rgb`);
  const res = await exec(ffmpeg, [
    '-v', 'error', '-y', '-ss', String(timeS), '-i', videoPath,
    '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', rawPath,
  ]);
  if (res.exitCode !== 0) throw new Error(res.stderr);
  const buf = readFileSync(rawPath);
  rmSync(rawPath, { force: true });
  return [buf[0] ?? 0, buf[1] ?? 0, buf[2] ?? 0];
}

describe('Phase 2: Edit graph schema, OTIO export, MLT/Kdenlive export, transparent overlays & compositor', () => {
  let root: string;
  let ffmpeg: string;
  let ffprobe: string;
  let hasLibvpxVp9 = false;

  beforeAll(async () => {
    ffmpeg = (await resolveFfmpeg()).path;
    ffprobe = (await resolveFfprobe()).path;
    const encoders = await exec(ffmpeg, ['-hide_banner', '-encoders']);
    const decoders = await exec(ffmpeg, ['-hide_banner', '-decoders']);
    hasLibvpxVp9 = encoders.stdout.includes('libvpx-vp9') && decoders.stdout.includes('libvpx-vp9');

    mkdirSync('.test-tmp', { recursive: true });
    root = mkdtempSync(path.resolve('.test-tmp/phase2-'));
    mkdirSync(path.join(root, '.bayaan'), { recursive: true });
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.join(root, 'media'), { recursive: true });
    mkdirSync(path.join(root, 'out'), { recursive: true });

    writeFileSync(
      path.join(root, 'src/timeline.ts'),
      `export const FPS = 24;
export const DURATION_IN_FRAMES = 72;
export const scenes = [
  { id: "hook", from: 0, durationInFrames: 36 },
  { id: "payoff", from: 36, durationInFrames: 36 },
] as const;
`,
    );

    // Clip A: pure blue (160x90, 24fps, 2s) + 440Hz tone.
    const mkA = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x2040D0:s=160x90:r=24:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      path.join(root, 'media/clip_a.mp4'),
    ]);
    if (mkA.exitCode !== 0) throw new Error(mkA.stderr);

    // Clip B: pure green (160x90, 30fps — mixed FPS!, 2s) + 660Hz tone.
    const mkB = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x20B040:s=160x90:r=30:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      path.join(root, 'media/clip_b.mp4'),
    ]);
    if (mkB.exitCode !== 0) throw new Error(mkB.stderr);

    // Clip C: portrait yellow (90x90 square, 24fps, 2s, NO audio stream) to test fit: 'contain' + silent fill + 3-clip concat->xfade.
    const mkC = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0xE0C020:s=90x90:r=24:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
      path.join(root, 'media/clip_c.mp4'),
    ]);
    if (mkC.exitCode !== 0) throw new Error(mkC.stderr);

    // Transparent RGBA PNG overlay: opaque red on left half (x < 80), 100% transparent on right half (x >= 80).
    const mkPng = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', "color=c=0xE61E1E:s=160x90:d=0.1,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,80),255,0)'",
      '-frames:v', '1',
      path.join(root, 'media/lower_third.png'),
    ]);
    if (mkPng.exitCode !== 0) throw new Error(mkPng.stderr);

    // Transparent ProRes 4444 MOV overlay (1s, red left half, transparent right half).
    const mkMov = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', "color=c=0xE61E1E:s=160x90:r=24:d=1,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,80),255,0)',format=yuva444p10le",
      '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le',
      path.join(root, 'media/overlay_prores.mov'),
    ]);
    if (mkMov.exitCode !== 0) throw new Error(mkMov.stderr);

    // Transparent VP9 WebM overlay (when libvpx-vp9 is built into FFmpeg).
    if (hasLibvpxVp9) {
      const mkWebm = await exec(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', "color=c=0xE61E1E:s=160x90:r=24:d=1,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,80),255,0)',format=yuva420p",
        '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-b:v', '200k',
        path.join(root, 'media/overlay_vp9.webm'),
      ]);
      if (mkWebm.exitCode !== 0) throw new Error(mkWebm.stderr);
    }

    // Master audio WAV (5s).
    const mkAudio = await exec(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=523.25:sample_rate=48000:duration=5',
      '-c:a', 'pcm_s16le',
      path.join(root, 'media/mix.wav'),
    ]);
    if (mkAudio.exitCode !== 0) throw new Error(mkAudio.stderr);
  });

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('resolves edit graphs linked to src/timeline.ts sceneIds and rejects unsafe, overlapping, or invalid configs with readable errors', async () => {
    const resolved = await resolveEditGraph({
      name: 'Story & "Cut" <1>',
      width: 160,
      height: 90,
      clips: [
        { id: 'c1', src: 'media/clip_a.mp4', inS: 0, sceneId: 'hook' },
        { id: 'c2', src: 'media/clip_b.mp4', inS: 0.2, sceneId: 'payoff', transitionIn: { type: 'dissolve', durationS: 0.25 } },
      ],
      overlays: [
        { id: 'ov1', src: 'media/lower_third.png', kind: 'image', sceneId: 'hook', opacity: 0.8 },
      ],
      audio: { src: 'media/mix.wav' },
    }, root);

    expect(resolved.fps).toBe(24);
    expect(resolved.clips[0]?.durationS).toBe(1.5);
    expect(resolved.clips[1]?.timelineStartS).toBe(1.25);
    expect(resolved.durationS).toBe(2.75);
    expect(resolved.overlays[0]).toMatchObject({ atS: 0, endS: 1.5, durationS: 1.5, opacity: 0.8 });

    // Reject path traversal, transition on first clip, consecutive overlapping transitions, mutually exclusive outS+durationS, control chars, odd size, and missing file.
    await expect(resolveEditGraph({
      clips: [{ id: 'x', src: '../escape.mp4', durationS: 1 }],
    }, root)).rejects.toThrow(/Invalid edit graph.*project-relative/i);
    await expect(resolveEditGraph({
      clips: [{ id: 'x', src: 'media/clip_a.mp4', durationS: 1, transitionIn: { type: 'dissolve', durationS: 0.2 } }],
    }, root)).rejects.toThrow(/first clip/i);
    await expect(resolveEditGraph({
      clips: [
        { id: 'c1', src: 'media/clip_a.mp4', durationS: 2 },
        { id: 'c2', src: 'media/clip_b.mp4', durationS: 2, transitionIn: { type: 'dissolve', durationS: 1.5 } },
        { id: 'c3', src: 'media/clip_c.mp4', durationS: 2, transitionIn: { type: 'dissolve', durationS: 1.5 } },
      ],
    }, root)).rejects.toThrow(/non-overlapping duration/i);
    await expect(resolveEditGraph({
      clips: [{ id: 'x', src: 'media/clip_a.mp4', inS: 0, outS: 1, durationS: 1 }],
    }, root)).rejects.toThrow(/both outS and durationS/i);
    await expect(resolveEditGraph({
      name: 'bad\u0007name',
      clips: [{ id: 'x', src: 'media/clip_a.mp4', durationS: 1 }],
    }, root)).rejects.toThrow(/control characters/i);
    await expect(resolveEditGraph({
      width: 161, height: 90, clips: [{ id: 'x', src: 'media/clip_a.mp4', durationS: 1 }],
    }, root)).rejects.toThrow(/even integers/i);
    await expect(loadEditGraph(root, '.bayaan/does-not-exist.json')).rejects.toThrow(/Create \.bayaan\/edit\.json/i);
  });

  it('exports spec-valid OpenTimelineIO (.otio) with exact handle trims and matching A1 duration, plus MLT/Kdenlive v1_tractor XML', async () => {
    const editJson = {
      name: 'Demo & <Hero> "Cut"',
      fps: 24,
      width: 160,
      height: 90,
      clips: [
        { id: 'c1', src: 'media/clip_a.mp4', inS: 0, durationS: 1.5 },
        { id: 'c2', src: 'media/clip_b.mp4', inS: 0, durationS: 1.5, transitionIn: { type: 'dissolve', durationS: 0.5 } },
        { id: 'c3', src: 'media/clip_c.mp4', inS: 0, durationS: 1.5, transitionIn: { type: 'dissolve', durationS: 0.5 } },
      ],
      overlays: [
        { id: 'ov1', src: 'media/lower_third.png', kind: 'image', atS: 0.25, durationS: 1.0, opacity: 0.75 },
        { id: 'ov2', src: 'media/lower_third.png', kind: 'image', atS: 0.5, durationS: 0.75, x: 10, y: 5 },
      ],
    };
    writeFileSync(path.join(root, '.bayaan/edit.json'), JSON.stringify(editJson, null, 2));

    // Export OTIO (no edit.audio -> verify V1 and A1 have identical total clip duration matching edit.durationS = 3.5s = 84 frames!)
    const otioRes = await exportOtio({ out: 'out/timeline.otio' }, { cwd: root });
    expect(otioRes.format).toBe('otio');
    type OtioItem = {
      OTIO_SCHEMA: string;
      transition_type?: string;
      in_offset?: { value: number };
      out_offset?: { value: number };
      source_range?: { start_time: { value: number }; duration: { value: number } };
      media_reference?: { available_range: { duration: { value: number } } };
    };
    const otioDoc = JSON.parse(readFileSync(path.join(root, 'out/timeline.otio'), 'utf8')) as {
      OTIO_SCHEMA: string;
      tracks: { children: Array<{ name: string; kind: string; children: OtioItem[] }> };
    };
    expect(otioDoc.OTIO_SCHEMA).toBe('Timeline.1');
    expect(otioDoc.tracks.children).toHaveLength(4); // V1 + V2 + V3 + A1

    const v1 = otioDoc.tracks.children[0]!;
    const a1 = otioDoc.tracks.children[3]!;
    const sumFrames = (items: OtioItem[]) =>
      items.reduce((s, item) => s + (item.OTIO_SCHEMA === 'Clip.1' || item.OTIO_SCHEMA === 'Gap.1' ? (item.source_range?.duration.value ?? 0) : 0), 0);
    // 3 clips * 36 frames - 2 transitions * 12 frames = 84 frames on BOTH V1 and A1!
    expect(sumFrames(v1.children)).toBe(84);
    expect(sumFrames(a1.children)).toBe(84);
    // Verify every Transition.1 handle fits strictly inside adjacent clip available_range!
    const v1Clips = v1.children.filter((c) => c.OTIO_SCHEMA === 'Clip.1');
    expect(v1Clips[0]!.source_range!.duration.value).toBe(30); // 36 - 6 tail handle
    expect(v1Clips[1]!.source_range!.start_time.value).toBe(6); // +6 head handle
    expect(v1Clips[1]!.source_range!.duration.value).toBe(24); // 36 - 6 head - 6 tail
    expect(v1Clips[2]!.source_range!.start_time.value).toBe(6);
    expect(v1Clips[2]!.source_range!.duration.value).toBe(30);
    expect(a1.children.filter((c) => c.OTIO_SCHEMA === 'Transition.1')).toHaveLength(2);

    // NTSC fractional FPS check (23.976 -> 24000/1001)
    const ntscResolved = await resolveEditGraph({ ...editJson, fps: 23.976 }, root);
    const ntscOtio = buildOtioTimeline(ntscResolved, { relativePaths: true }) as { global_start_time: { rate: number } };
    expect(ntscOtio.global_start_time.rate).toBeCloseTo(24000 / 1001, 6);

    // Export MLT / Kdenlive XML and verify v1_tractor, B->A reverse="1", black_bg length, and native audio mix!
    const mltRes = await exportMlt({ out: 'out/project.kdenlive' }, { cwd: root });
    expect(mltRes.format).toBe('mlt');
    const xml = readFileSync(path.join(root, 'out/project.kdenlive'), 'utf8');
    expect(xml).toContain('title="Demo &amp; &lt;Hero&gt; &quot;Cut&quot;"');
    expect(xml).toContain('<property name="length">84</property>'); // black_bg explicit length
    expect(xml).toContain('<tractor id="v1_tractor"');
    expect(xml).toContain('<producer id="clip_0">');
    expect(xml).toContain('<property name="reverse">1</property>'); // B->A dissolve on clip 3
    expect(xml).toContain('<property name="mlt_service">mix</property>'); // native clip audio mixed!
    expect(xml).toContain('<property name="rect">0 0 160 90 0.75</property>');

    // Verify buildMltXml relative paths mode
    const relXml = buildMltXml(ntscResolved, { relativePaths: true });
    expect(relXml).toContain('<property name="resource">media/clip_a.mp4</property>');

    // Real CLI smoke tests
    const cli = path.resolve('dist/cli.js');
    const otioCli = await exec(process.execPath, [cli, 'export', 'otio', '--out', 'out/cli.otio', '--json'], { cwd: root });
    expect(otioCli.exitCode, otioCli.stderr).toBe(0);
    expect(exportOtioResultSchema.parse(JSON.parse(otioCli.stdout)).format).toBe('otio');
    const mltCli = await exec(process.execPath, [cli, 'export', 'mlt', '--out', 'out/cli.mlt', '--json'], { cwd: root });
    expect(mltCli.exitCode, mltCli.stderr).toBe(0);
    expect(exportMltResultSchema.parse(JSON.parse(mltCli.stdout)).format).toBe('mlt');
  });

  it('composites 3 mixed-FPS clips (concat + xfade + contain letterbox + native/muted/silent audio), 0.5-opacity PNG, ProRes 4444 MOV, and VP9 WebM alpha overlays', async () => {
    // 1. 3-clip edit mixing hard cut (clip_a -> clip_b) THEN xfade (clip_b -> clip_c, mixed 24fps/30fps + fit:contain + native audio w/ muted clip + 50% opacity overlay)
    const editMixed = {
      name: 'Mixed Cut + Xfade + Native Audio',
      fps: 24,
      width: 160,
      height: 90,
      clips: [
        { id: 'c1', src: 'media/clip_a.mp4', inS: 0, durationS: 1.0 },
        { id: 'c2', src: 'media/clip_b.mp4', inS: 0, durationS: 1.0, muted: true }, // hard cut after c1 -> concat!
        { id: 'c3', src: 'media/clip_c.mp4', inS: 0, durationS: 1.0, fit: 'contain', transitionIn: { type: 'dissolve', durationS: 0.4 } }, // xfade after concat!
      ],
      overlays: [
        { id: 'half_red', src: 'media/lower_third.png', kind: 'image', atS: 0, durationS: 0.8, opacity: 0.5 },
        { id: 'mov_ov', src: 'media/overlay_prores.mov', kind: 'video', atS: 1.0, durationS: 0.5, opacity: 1.0 },
      ],
    };
    writeFileSync(path.join(root, '.bayaan/edit-mixed.json'), JSON.stringify(editMixed, null, 2));

    // Check duration-preserving hard-cut fallback when xfade is absent
    const resolved = await resolveEditGraph(editMixed, root);
    const noXfade = buildCompositeFilterGraph(resolved, { hasXfade: false, clipHasAudio: [true, true, false] });
    expect(noXfade.warnings.some((w) => /xfade/i.test(w))).toBe(true);
    expect(noXfade.filterComplex).toContain('format=rgb');
    expect(noXfade.filterComplex).not.toContain('format=auto');

    // Render 3-clip mixed hard-cut + xfade + contain + ProRes MOV overlay!
    const mixedRes = await compositeEdit(
      { edit: '.bayaan/edit-mixed.json', out: 'out/mixed.mp4', engine: 'ffmpeg' },
      { cwd: root },
    );
    expect(mixedRes.ok).toBe(true);
    expect(mixedRes.hasAudio).toBe(true);
    expect(mixedRes.duration).toBeGreaterThanOrEqual(2.5);

    // At t = 0.3s: 50%-opacity red overlay on left over blue clip A -> blended purple (both R and B moderate, ~100-150)!
    const blendedLeft = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 0.3, 20, 45, root);
    expect(blendedLeft[0]).toBeGreaterThan(80);
    expect(blendedLeft[0]).toBeLessThan(180);
    expect(blendedLeft[2]).toBeGreaterThan(80);
    expect(blendedLeft[2]).toBeLessThan(180);
    // Transparent right half stays pure blue!
    const rightBlue = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 0.3, 120, 45, root);
    expect(rightBlue[2]).toBeGreaterThan(150);
    expect(rightBlue[0]).toBeLessThan(70);

    // At t = 1.2s: ProRes 4444 MOV overlay over green clip B -> left red, right green!
    const movLeft = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 1.2, 20, 45, root);
    const movRight = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 1.2, 120, 45, root);
    expect(movLeft[0]).toBeGreaterThan(150);
    expect(movRight[1]).toBeGreaterThan(130);

    // At t = 2.4s: square yellow clip C with fit: 'contain' -> black pillarbox at x = 5, yellow at center x = 80!
    const pillarEdge = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 2.4, 5, 45, root);
    const yellowCenter = await samplePixelRgb(ffmpeg, path.join(root, 'out/mixed.mp4'), 2.4, 80, 45, root);
    expect(pillarEdge[0]).toBeLessThan(20);
    expect(pillarEdge[1]).toBeLessThan(20);
    expect(yellowCenter[0]).toBeGreaterThan(160);
    expect(yellowCenter[1]).toBeGreaterThan(140);

    // Verify BT.709 color tags
    const probeJson = await exec(ffprobe, [
      '-v', 'error', '-show_streams', '-of', 'json', path.join(root, 'out/mixed.mp4'),
    ]);
    const streams = (JSON.parse(probeJson.stdout) as { streams: Record<string, unknown>[] }).streams;
    const videoStream = streams.find((s) => s.codec_type === 'video');
    expect(videoStream?.color_space).toBe('bt709');
    expect(videoStream?.color_primaries).toBe('bt709');
    expect(videoStream?.color_transfer).toBe('bt709');

    // 2. Real VP9 .webm alpha overlay composite pixel test (when libvpx-vp9 is available)!
    if (hasLibvpxVp9) {
      writeFileSync(
        path.join(root, '.bayaan/edit-vp9.json'),
        JSON.stringify({
          fps: 24, width: 160, height: 90,
          clips: [{ id: 'c1', src: 'media/clip_a.mp4', inS: 0, durationS: 1.0 }],
          overlays: [{ id: 'vp9', src: 'media/overlay_vp9.webm', kind: 'video', atS: 0, durationS: 1.0 }],
          audio: { src: 'media/mix.wav' },
        }),
      );
      const vp9Res = await compositeEdit(
        { edit: '.bayaan/edit-vp9.json', out: 'out/vp9-comp.mp4', engine: 'ffmpeg' },
        { cwd: root },
      );
      expect(vp9Res.ok).toBe(true);
      const vp9Left = await samplePixelRgb(ffmpeg, path.join(root, 'out/vp9-comp.mp4'), 0.4, 20, 45, root);
      const vp9Right = await samplePixelRgb(ffmpeg, path.join(root, 'out/vp9-comp.mp4'), 0.4, 120, 45, root);
      expect(vp9Left[0]).toBeGreaterThan(150); // opaque red left
      expect(vp9Right[2]).toBeGreaterThan(150); // transparent right shows pure blue clip A (NOT black/red!)
      expect(vp9Right[0]).toBeLessThan(70);
    }

    // 3. Reject EOF overflow and non-MP4/MOV output extensions cleanly
    writeFileSync(
      path.join(root, '.bayaan/edit-eof.json'),
      JSON.stringify({ clips: [{ id: 'too_long', src: 'media/clip_a.mp4', inS: 0, durationS: 10 }] }),
    );
    await expect(
      compositeEdit({ edit: '.bayaan/edit-eof.json', out: 'out/eof.mp4' }, { cwd: root }),
    ).rejects.toThrow(/exceeding source duration/i);
    await expect(
      compositeEdit({ edit: '.bayaan/edit-mixed.json', out: 'out/bad.webm' }, { cwd: root }),
    ).rejects.toThrow(/\.mp4/i);

    // 4. Real CLI smoke test
    const cli = path.resolve('dist/cli.js');
    const cliRun = await exec(
      process.execPath,
      [cli, 'composite', '--edit', '.bayaan/edit-mixed.json', '--out', 'out/cli-comp.mp4', '--json'],
      { cwd: root },
    );
    expect(cliRun.exitCode, cliRun.stderr).toBe(0);
    expect(compositeResultSchema.parse(JSON.parse(cliRun.stdout)).ok).toBe(true);
  });

  it('validates --engine melt errors, rejects broken melt binaries, and invokes melt safely with target=<path> + offscreen Qt', async () => {
    await expect(
      compositeEdit(
        { edit: '.bayaan/edit-mixed.json', out: 'out/melt-missing.mp4', engine: 'melt' },
        { cwd: root, engineDetect: { env: { PATH: '' } } },
      ),
    ).rejects.toBeInstanceOf(MissingDependencyError);

    // Explicit BAYAAN_MELT pointing to missing file must NOT fall back to PATH; non-zero exit must report found: false.
    expect((await detectMelt({ env: { BAYAAN_MELT: '/nonexistent/melt' } })).found).toBe(false);
    const brokenBin = path.join(root, 'broken-melt');
    writeFileSync(brokenBin, '#!/bin/sh\necho "libmlt.so missing" >&2\nexit 127\n');
    chmodSync(brokenBin, 0o755);
    expect((await detectMelt({ env: { BAYAAN_MELT: brokenBin } })).found).toBe(false);

    // Mocked working melt binary
    const fakeMelt = path.join(root, 'fake-melt');
    writeFileSync(fakeMelt, '#!/bin/sh\nexit 0\n');
    chmodSync(fakeMelt, 0o755);
    let seenMeltArgs: readonly string[] = [];
    let seenMeltEnv: Record<string, string | undefined> | undefined;
    const meltResult = await compositeEdit(
      { edit: '.bayaan/edit-mixed.json', out: 'out/melt-out.mp4', engine: 'melt' },
      {
        cwd: root,
        engineDetect: { env: { BAYAAN_MELT: fakeMelt } },
        exec: async (bin, args, opts) => {
          if (bin === fakeMelt) {
            if (args[0] === '-version') return { exitCode: 0, stdout: 'melt 7.24.0', stderr: '' };
            seenMeltArgs = args;
            seenMeltEnv = opts?.env;
            const targetArg = args.find((a) => a.startsWith('target='))!;
            const outFile = targetArg.slice('target='.length);
            writeFileSync(outFile, readFileSync(path.join(root, 'media/clip_a.mp4')));
            return { exitCode: 0, stdout: '', stderr: '' };
          }
          return exec(bin, args, opts);
        },
      },
    );
    expect(meltResult.engine).toBe('melt');
    expect(seenMeltArgs).toContain('-profile');
    expect(seenMeltArgs).toContain('avformat');
    expect(seenMeltArgs.some((a) => a.startsWith('target='))).toBe(true);
    expect(seenMeltEnv?.QT_QPA_PLATFORM).toBe('offscreen');
    const info = await probeMedia({ ffmpeg, ffprobe, exec }, path.join(root, 'out/melt-out.mp4'));
    expect(info.width).toBe(160);
  });

  it('builds deterministic render-overlay args, verifies ProRes & VP9 alpha via ffprobe, and rejects invalid ranges/paths', async () => {
    expect(
      overlayRenderArgs({
        entry: 'src/index.ts',
        compositionId: 'Overlay',
        outPath: 'out/ov.mov',
        codec: 'prores',
        frames: { start: 0, end: 59 },
        verbose: false,
      }),
    ).toEqual([
      'render', 'src/index.ts', 'Overlay', 'out/ov.mov',
      '--codec=prores', '--prores-profile=4444', '--pixel-format=yuva444p10le', '--image-format=png',
      '--frames=0-59', '--muted', '--overwrite', '--log=error',
    ]);

    writeFileSync(path.join(root, 'src/index.ts'), 'export {};\n');
    const output = createOutput({ json: true });

    // ProRes 4444 MOV alpha verification
    const proresResult = await renderOverlay(
      { out: 'out/hud.mov', codec: 'prores', from: '0', to: '1' },
      output,
      {
        cwd: root,
        remotion: {
          fileExists: (p) => p.replace(/\\/g, '/').includes('@remotion/cli'),
          readFile: () => JSON.stringify({ version: '4.0.0', bin: { remotion: 'remotion-cli.js' } }),
        },
        exec: async (bin, args, opts) => {
          if (args.includes('compositions')) {
            return { exitCode: 0, stdout: 'OverlayHUD    24    160x90    48 (2.00s)\n', stderr: '' };
          }
          if (args.includes('render')) {
            const outArg = args[args.indexOf('OverlayHUD') + 1]!;
            writeFileSync(outArg, readFileSync(path.join(root, 'media/overlay_prores.mov')));
            return { exitCode: 0, stdout: '', stderr: '' };
          }
          return exec(bin, args, opts);
        },
      },
    );
    expect(proresResult.hasAlpha).toBe(true);
    expect(proresResult.pixelFormat).toMatch(/^yuva444p(?:10|12)le$/);
    expect(proresResult.warnings).toEqual([]);

    // VP9 WebM alpha verification (probing with libvpx-vp9 + alpha_mode=1!)
    if (hasLibvpxVp9) {
      const vp9Result = await renderOverlay(
        { out: 'out/hud.webm', codec: 'vp9' },
        output,
        {
          cwd: root,
          remotion: {
            fileExists: (p) => p.replace(/\\/g, '/').includes('@remotion/cli'),
            readFile: () => JSON.stringify({ version: '4.0.0', bin: { remotion: 'remotion-cli.js' } }),
          },
          exec: async (bin, args, opts) => {
            if (args.includes('compositions')) {
              return { exitCode: 0, stdout: 'OverlayHUD    24    160x90    24 (1.00s)\n', stderr: '' };
            }
            if (args.includes('render')) {
              const outArg = args[args.indexOf('OverlayHUD') + 1]!;
              writeFileSync(outArg, readFileSync(path.join(root, 'media/overlay_vp9.webm')));
              return { exitCode: 0, stdout: '', stderr: '' };
            }
            return exec(bin, args, opts);
          },
        },
      );
      expect(vp9Result.hasAlpha).toBe(true);
      expect(vp9Result.pixelFormat).toBe('yuva420p');
      expect(vp9Result.warnings).toEqual([]);
    }

    // Strict range, codec/ext, flag-injection, and entry traversal rejections
    const mockRemotion = {
      cwd: root,
      remotion: {
        fileExists: (p: string) => p.replace(/\\/g, '/').includes('@remotion/cli'),
        readFile: () => JSON.stringify({ version: '4.0.0', bin: { remotion: 'remotion-cli.js' } }),
      },
      exec: async () => ({ exitCode: 0, stdout: 'OverlayHUD    24    160x90    48 (2.00s)\n', stderr: '' }),
    };
    await expect(renderOverlay({ out: 'out/hud.mov', from: '-1', to: '1' }, output, mockRemotion)).rejects.toThrow(/--from must be >= 0/i);
    await expect(renderOverlay({ out: 'out/hud.mov', from: '1.5', to: '1' }, output, mockRemotion)).rejects.toThrow(/strictly greater/i);
    await expect(renderOverlay({ out: 'out/hud.mov', from: '0', to: '5' }, output, mockRemotion)).rejects.toThrow(/exceeds composition/i);
    await expect(renderOverlay({ out: 'out/hud.mov', entry: '../escape.ts' }, output, mockRemotion)).rejects.toThrow(/inside the project/i);
    await expect(renderOverlay({ out: 'out/hud.mov', composition: '--malicious' }, output, mockRemotion)).rejects.toThrow(/not a flag/i);
    await expect(renderOverlay({ out: 'out/hud.mp4', codec: 'prores' }, output, mockRemotion)).rejects.toThrow(/\.mov/i);
    await expect(renderOverlay({ out: '.', codec: 'prores' }, output, mockRemotion)).rejects.toThrow(/file path/i);
  });

  it('probes optional melt and kdenlive engines in detectEngines() and bayaan doctor cleanly', async () => {
    const empty = await detectEngines({ env: { PATH: '' } });
    expect(empty.melt.found).toBe(false);
    expect(empty.kdenlive.found).toBe(false);

    const report = await collectDoctorReport({ cwd: root, engineDetect: { env: { PATH: '' } } });
    expect(report.ok).toBe(true);
    expect(report.engines?.melt.found).toBe(false);
    expect(report.filters.optional).toHaveProperty('xfade');
  });
});

import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { compositeEdit } from '../src/commands/composite.js';
import { buildMltXml } from '../src/edit/mlt.js';
import type { ResolvedEdit } from '../src/edit/schema.js';
import { detectMelt } from '../src/engines/detect.js';
import { resolveFfmpeg } from '../src/ffmpeg/resolve.js';
import { createExec } from '../src/ffmpeg/run.js';

const execFileAsync = promisify(execFile);

const temps: string[] = [];
async function makeTempDir(prefix = 'bayaan-mlt-matte-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function baseResolvedEdit(overrides: Partial<ResolvedEdit> = {}): ResolvedEdit {
  return {
    version: 1,
    name: 'matte-test',
    fps: 30,
    width: 1920,
    height: 1080,
    durationS: 4,
    clips: [
      {
        id: 'c1',
        src: 'media/bg.mp4',
        absSrc: '/proj/media/bg.mp4',
        inS: 0,
        outS: 4,
        durationS: 4,
        timelineStartS: 0,
        timelineEndS: 4,
        fit: 'cover',
        speed: 1,
        loop: false,
        volume: 1,
        muted: true,
      },
    ],
    overlays: [],
    ...overrides,
  };
}

async function sampleRgbPixel(
  ffmpegPath: string,
  videoPath: string,
  width: number,
  x: number,
  y: number,
  frameIdx = 5,
): Promise<[number, number, number]> {
  const { stdout } = await execFileAsync(
    ffmpegPath,
    [
      '-v',
      'error',
      '-i',
      videoPath,
      '-vf',
      `select=eq(n\\,${frameIdx}),scale=in_color_matrix=bt709:out_color_matrix=bt709,format=rgb24`,
      '-vframes',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 10 * 1024 * 1024 },
  );
  const off = (y * width + x) * 3;
  return [stdout[off]!, stdout[off + 1]!, stdout[off + 2]!];
}

describe('MLT native overlay.matte support', () => {
  it('emits matte producer, sub-tractor, and composite transition for video matte with inS > 0, rect, and opacity', () => {
    const edit = baseResolvedEdit({
      overlays: [
        {
          id: 'fg',
          src: 'media/fg.mp4',
          absSrc: '/proj/media/fg.mp4',
          kind: 'video',
          inS: 0.5,
          atS: 1,
          endS: 3,
          durationS: 2,
          x: 120,
          y: 60,
          width: 960,
          height: 540,
          opacity: 0.75,
          speed: 1,
          loop: false,
          matte: {
            src: 'out/fg-matte.mp4',
            absSrc: '/proj/out/fg-matte.mp4',
            kind: 'video',
            inS: 1.5,
            invert: false,
          },
        },
      ],
    });

    const xml = buildMltXml(edit);

    // Matte producer declared without in/out (no double-seeking) and audio disabled.
    expect(xml).toContain('<producer id="overlay_0_matte">');
    expect(xml).not.toMatch(/<producer id="overlay_0_matte"[^>]*\bin=/);
    expect(xml).toContain('<property name="resource">/proj/out/fg-matte.mp4</property>');
    expect(xml).toContain('<property name="mlt_service">avformat</property>');
    expect(xml).not.toContain('<filter mlt_service="invert"/>');

    // Sub-tractor binds overlay foreground (in=15..74) and matte (in=45..104) over 60 local frames (0..59).
    expect(xml).toContain('<playlist id="playlist_overlay_0_fg">\n    <entry producer="overlay_0" in="15" out="74"/>');
    expect(xml).toContain(
      '<playlist id="playlist_overlay_0_matte">\n    <entry producer="overlay_0_matte" in="45" out="104"/>',
    );
    expect(xml).toContain('<tractor id="overlay_matte_tractor_0" in="0" out="59">');
    expect(xml).toContain('<track producer="playlist_overlay_0_fg"/>');
    expect(xml).toContain('<track producer="playlist_overlay_0_matte"/>');
    expect(xml).toContain('<property name="mlt_service">matte</property>');

    // Overlay lane playlist references the matte sub-tractor after leading blank (30 frames = 1s).
    expect(xml).toContain(
      '<playlist id="playlist_overlay_0">\n    <blank length="30"/>\n    <entry producer="overlay_matte_tractor_0" in="0" out="59"/>',
    );

    // Main tractor composites the matted sub-tractor with explicit geometry, opacity, progressive, and distort=1.
    expect(xml).toContain('<transition in="30" out="89">');
    expect(xml).toContain('<property name="mlt_service">composite</property>');
    expect(xml).toContain('<property name="progressive">1</property>');
    expect(xml).toContain('<property name="geometry">120 60 960 540 0.75</property>');
    expect(xml).toContain('<property name="fill">1</property>');
    expect(xml).toContain('<property name="distort">1</property>');
  });

  it('emits qimage length, invert filter, fit modes, and relative paths for image matte + mixed overlays', () => {
    const edit = baseResolvedEdit({
      overlays: [
        {
          id: 'banner',
          src: 'media/banner.png',
          absSrc: '/proj/media/banner.png',
          kind: 'image',
          inS: 0,
          atS: 0,
          endS: 2,
          durationS: 2,
          x: 0,
          y: 0,
          opacity: 1,
          speed: 1,
          loop: false,
        },
        {
          id: 'subject',
          src: 'media/subject.mp4',
          absSrc: '/proj/media/subject.mp4',
          kind: 'video',
          inS: 0,
          atS: 0,
          endS: 2,
          durationS: 2,
          x: 0,
          y: 0,
          fit: 'cover',
          opacity: 1,
          speed: 1,
          loop: false,
          matte: {
            src: 'media/mask.png',
            absSrc: '/proj/media/mask.png',
            kind: 'image',
            inS: 0,
            invert: true,
          },
        },
        {
          id: 'pip',
          src: 'media/pip.mp4',
          absSrc: '/proj/media/pip.mp4',
          kind: 'video',
          inS: 0,
          atS: 2,
          endS: 4,
          durationS: 2,
          x: 100,
          y: 100,
          width: 400,
          height: 300,
          fit: 'contain',
          opacity: 0.9,
          speed: 1,
          loop: false,
          matte: {
            src: 'media/pip-matte.mp4',
            absSrc: '/proj/media/pip-matte.mp4',
            kind: 'video',
            inS: 0,
            invert: false,
          },
        },
      ],
    });

    const xml = buildMltXml(edit, { relativePaths: true });

    // Non-matte overlay_0 keeps qtblend unchanged.
    expect(xml).toContain('<entry producer="overlay_0" in="0" out="59"/>');
    expect(xml).toContain('<property name="mlt_service">qtblend</property>');

    // Image matte uses qimage + length=60 + invert filter + relative path.
    expect(xml).toContain(
      '  <producer id="overlay_2_matte">\n' +
        '    <property name="resource">media/mask.png</property>\n' +
        '    <property name="mlt_service">qimage</property>\n' +
        '    <property name="audio_index">-1</property>\n' +
        '    <property name="length">60</property>\n' +
        '    <filter mlt_service="invert"/>\n' +
        '  </producer>',
    );

    // fit: cover emits crop_to_fill=1 + centred alignment.
    expect(xml).toContain('<property name="crop_to_fill">1</property>');
    expect(xml).toContain('<property name="halign">centre</property>');
    expect(xml).toContain('<property name="valign">middle</property>');

    // fit: contain emits distort=0 + centred alignment.
    expect(xml).toContain('<property name="geometry">100 100 400 300 0.9</property>');
    expect(xml).toContain('<property name="distort">0</property>');
  });

  it('keeps XML identical for overlays without matte (no matte tractors or composite transitions)', () => {
    const edit = baseResolvedEdit({
      overlays: [
        {
          id: 'logo',
          src: 'media/logo.png',
          absSrc: '/proj/media/logo.png',
          kind: 'image',
          inS: 0,
          atS: 0.5,
          endS: 2.5,
          durationS: 2,
          x: 40,
          y: 20,
          width: 200,
          height: 100,
          opacity: 0.8,
          speed: 1,
          loop: false,
        },
      ],
    });

    const xml = buildMltXml(edit);
    expect(xml).not.toContain('overlay_matte_tractor_');
    expect(xml).not.toContain('<property name="mlt_service">matte</property>');
    expect(xml).not.toContain('<property name="mlt_service">composite</property>');
    expect(xml).toContain('<property name="mlt_service">qtblend</property>');
    expect(xml).toContain('<property name="rect">40 20 200 100 0.8</property>');
  });

  it('composite --engine melt accepts overlay.matte (mocked melt) while still rejecting loop: true', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    await mkdir(path.join(dir, 'media'), { recursive: true });

    const bgPath = path.join(dir, 'media/bg.mp4');
    const fgPath = path.join(dir, 'media/fg.mp4');
    const mattePath = path.join(dir, 'media/matte.mp4');
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x0000FF:s=160x90:r=15:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', bgPath,
    ]);
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xFF0000:s=160x90:r=15:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fgPath,
    ]);
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xFFFFFF:s=160x90:r=15:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuvj420p', '-color_range', 'pc', mattePath,
    ]);

    const fakeMelt = path.join(dir, 'fake-melt');
    await writeFile(fakeMelt, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(fakeMelt, 0o755);

    const editMattePath = path.join(dir, 'edit-matte.json');
    await writeFile(
      editMattePath,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 1 }],
        overlays: [
          {
            id: 'fg',
            src: 'media/fg.mp4',
            atS: 0,
            durationS: 1,
            x: 10,
            y: 10,
            width: 80,
            height: 45,
            opacity: 0.5,
            matte: { src: 'media/matte.mp4', invert: true },
          },
        ],
      }),
      'utf8',
    );

    const realExec = createExec();
    let capturedMlt = '';
    const res = await compositeEdit(
      { edit: 'edit-matte.json', out: 'out/melt-matte.mp4', engine: 'melt', project: dir },
      {
        cwd: dir,
        engineDetect: { env: { BAYAAN_MELT: fakeMelt } },
        exec: async (bin, args, opts) => {
          if (bin === fakeMelt) {
            if (args[0] === '-version') return { exitCode: 0, stdout: 'melt 7.42.0', stderr: '' };
            const mltFile = args.find((a) => a.endsWith('.mlt'))!;
            capturedMlt = await readFile(mltFile, 'utf8');
            const targetArg = args.find((a) => a.startsWith('target='))!;
            await writeFile(targetArg.slice('target='.length), await readFile(bgPath));
            return { exitCode: 0, stdout: '', stderr: '' };
          }
          return realExec(bin, args, opts);
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.engine).toBe('melt');
    expect(capturedMlt).toContain('<tractor id="overlay_matte_tractor_0" in="0" out="14">');
    expect(capturedMlt).toContain('<property name="mlt_service">matte</property>');
    expect(capturedMlt).toContain('<filter mlt_service="invert"/>');
    expect(capturedMlt).toContain('<property name="geometry">10 10 80 45 0.5</property>');

    // loop: true guard remains enforced for --engine melt.
    const editLoopPath = path.join(dir, 'edit-loop.json');
    await writeFile(
      editLoopPath,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 1, loop: true }],
      }),
      'utf8',
    );
    await expect(
      compositeEdit(
        { edit: 'edit-loop.json', out: 'out/loop.mp4', engine: 'melt', project: dir },
        { cwd: dir, engineDetect: { env: { BAYAAN_MELT: fakeMelt } } },
      ),
    ).rejects.toThrow(/loop: true/);
  });

  it('rejects non-MLT binaries named melt (such as WiX Toolset melt.exe on Windows)', async () => {
    const dir = await makeTempDir();
    const fakeWixMelt = path.join(dir, 'melt');
    await writeFile(fakeWixMelt, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const detected = await detectMelt({
      env: { BAYAAN_MELT: fakeWixMelt },
      exec: async () => ({
        exitCode: 0,
        stdout: 'Windows Installer XML Toolset Decompiler version 3.14.1.8722\nCopyright (c) .NET Foundation.\n',
        stderr: '',
      }),
    });
    expect(detected).toEqual({ found: false, path: null, version: null });
  });

  it('matches FFmpeg alphamerge pixel-for-pixel with real melt (normal, inverted, inS > 0, image matte, rect + opacity)', async () => {
    const meltInfo = await detectMelt();
    if (!meltInfo.found || !meltInfo.path) {
      return;
    }

    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    await mkdir(path.join(dir, 'media'), { recursive: true });

    const bgPath = path.join(dir, 'media/bg.mp4');
    const fgPath = path.join(dir, 'media/fg.mp4');
    const matteVidPath = path.join(dir, 'media/matte.mp4');
    const matteImgPath = path.join(dir, 'media/matte.png');

    // 320x180 @ 15fps, 2s: blue BG, red FG
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x0000FF:s=320x180:r=15:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      bgPath,
    ]);
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xFF0000:s=320x180:r=15:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      fgPath,
    ]);
    // 0..1s: left white, right black; 1..2s: left black, right white
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0xFFFFFF:s=160x180:r=15:d=1',
      '-f', 'lavfi', '-i', 'color=c=0x000000:s=160x180:r=15:d=1',
      '-filter_complex',
      '[0:v][1:v]hstack=inputs=2[m1];[1:v][0:v]hstack=inputs=2[m2];[m1][m2]concat=n=2:v=1:a=0,scale=out_range=pc,format=yuvj420p[out]',
      '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuvj420p', '-color_range', 'pc',
      matteVidPath,
    ]);
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-i', matteVidPath, '-frames:v', '1', '-vf', 'format=gray', matteImgPath,
    ]);

    const runPair = async (name: string, overlay: Record<string, unknown>) => {
      const editFile = `edit-${name}.json`;
      await writeFile(
        path.join(dir, editFile),
        JSON.stringify({
          version: 1,
          width: 320,
          height: 180,
          fps: 15,
          clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 1 }],
          overlays: [{ id: 'fg', src: 'media/fg.mp4', atS: 0, durationS: 1, ...overlay }],
        }),
        'utf8',
      );
      const ffOut = `out/${name}-ff.mp4`;
      const meltOut = `out/${name}-melt.mp4`;
      await compositeEdit({ edit: editFile, out: ffOut, engine: 'ffmpeg', project: dir }, { cwd: dir });
      await compositeEdit({ edit: editFile, out: meltOut, engine: 'melt', project: dir }, { cwd: dir });
      return { ffPath: path.join(dir, ffOut), meltPath: path.join(dir, meltOut) };
    };

    const expectRgbClose = (actual: [number, number, number], expected: [number, number, number], tol = 10) => {
      expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(tol);
      expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(tol);
      expect(Math.abs(actual[2] - expected[2])).toBeLessThanOrEqual(tol);
    };

    // 1. Normal video matte: left RED, right BLUE
    const normal = await runPair('normal', { matte: { src: 'media/matte.mp4' } });
    const ffNormL = await sampleRgbPixel(ffmpeg, normal.ffPath, 320, 80, 90);
    const ffNormR = await sampleRgbPixel(ffmpeg, normal.ffPath, 320, 240, 90);
    const meltNormL = await sampleRgbPixel(ffmpeg, normal.meltPath, 320, 80, 90);
    const meltNormR = await sampleRgbPixel(ffmpeg, normal.meltPath, 320, 240, 90);
    expect(meltNormL[0]).toBeGreaterThan(230);
    expect(meltNormR[2]).toBeGreaterThan(230);
    expectRgbClose(meltNormL, ffNormL);
    expectRgbClose(meltNormR, ffNormR);

    // 2. Inverted video matte: left BLUE, right RED
    const inverted = await runPair('invert', { matte: { src: 'media/matte.mp4', invert: true } });
    const ffInvL = await sampleRgbPixel(ffmpeg, inverted.ffPath, 320, 80, 90);
    const ffInvR = await sampleRgbPixel(ffmpeg, inverted.ffPath, 320, 240, 90);
    const meltInvL = await sampleRgbPixel(ffmpeg, inverted.meltPath, 320, 80, 90);
    const meltInvR = await sampleRgbPixel(ffmpeg, inverted.meltPath, 320, 240, 90);
    expect(meltInvL[2]).toBeGreaterThan(230);
    expect(meltInvR[0]).toBeGreaterThan(230);
    expectRgbClose(meltInvL, ffInvL);
    expectRgbClose(meltInvR, ffInvR);

    // 3. Video matte with inS: 1.0 (second half of matte is flipped -> left BLUE, right RED)
    const seeked = await runPair('ins', { matte: { src: 'media/matte.mp4', inS: 1 } });
    const ffSeekL = await sampleRgbPixel(ffmpeg, seeked.ffPath, 320, 80, 90);
    const ffSeekR = await sampleRgbPixel(ffmpeg, seeked.ffPath, 320, 240, 90);
    const meltSeekL = await sampleRgbPixel(ffmpeg, seeked.meltPath, 320, 80, 90);
    const meltSeekR = await sampleRgbPixel(ffmpeg, seeked.meltPath, 320, 240, 90);
    expectRgbClose(meltSeekL, ffSeekL);
    expectRgbClose(meltSeekR, ffSeekR);

    // 4. Image matte (kind: 'image')
    const imgMatte = await runPair('img', { matte: { src: 'media/matte.png', kind: 'image' } });
    expectRgbClose(
      await sampleRgbPixel(ffmpeg, imgMatte.meltPath, 320, 80, 90),
      await sampleRgbPixel(ffmpeg, imgMatte.ffPath, 320, 80, 90),
    );
    expectRgbClose(
      await sampleRgbPixel(ffmpeg, imgMatte.meltPath, 320, 240, 90),
      await sampleRgbPixel(ffmpeg, imgMatte.ffPath, 320, 240, 90),
    );

    // 5. Non-default rect (x=80, y=45, width=160, height=90) + opacity 0.5
    const rectOp = await runPair('rect-op', {
      x: 80,
      y: 45,
      width: 160,
      height: 90,
      opacity: 0.5,
      matte: { src: 'media/matte.mp4' },
    });
    expectRgbClose(
      await sampleRgbPixel(ffmpeg, rectOp.meltPath, 320, 20, 20),
      await sampleRgbPixel(ffmpeg, rectOp.ffPath, 320, 20, 20),
    );
    expectRgbClose(
      await sampleRgbPixel(ffmpeg, rectOp.meltPath, 320, 110, 90),
      await sampleRgbPixel(ffmpeg, rectOp.ffPath, 320, 110, 90),
    );
    expectRgbClose(
      await sampleRgbPixel(ffmpeg, rectOp.meltPath, 320, 200, 90),
      await sampleRgbPixel(ffmpeg, rectOp.ffPath, 320, 200, 90),
    );
  });
});

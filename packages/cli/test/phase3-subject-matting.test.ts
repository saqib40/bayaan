import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCompositeFilterGraph,
  buildKeyMatteFilter,
  buildMatteCommandArgv,
  collectDoctorReport,
  compositeEdit,
  createExec,
  createOutput,
  detectMattingCapabilities,
  exportMlt,
  exportOtio,
  generateCutout,
  normalizeKeyColor,
  recommendedRvmDownsample,
  resolveEditGraph,
  resolveFfmpeg,
  resolveFfprobe,
  runCutout,
  runDoctor,
} from '../src/index.js';

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');
const temps: string[] = [];
async function makeTempDir(prefix = 'bayaan-p3-'): Promise<string> {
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
  const dur = options.durationS ?? 0.6;
  const res = await exec(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${options.backdropHex}:s=${w}x${h}:r=${fps}:d=${dur}`,
    '-f', 'lavfi', '-i', `color=c=${options.subjectHex}:s=${halfW}x${h}:r=${fps}:d=${dur}`,
    '-filter_complex', '[0:v][1:v]overlay=0:0,format=yuv420p',
    '-c:v', 'libx264',
    '-crf', '14',
    '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-color_range', 'tv',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeSubjectOnBackdropMp4 failed: ${res.stderr}`);
}

async function makeOddDimensionMov(ffmpeg: string, outFile: string): Promise<void> {
  const exec = createExec();
  // Convert to rgb24 BEFORE cropping so FFmpeg produces a genuine odd-dimension 161x91 QuickTime PNG video.
  const res = await exec(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x00FF00:s=162x92:r=15:d=0.4',
    '-f', 'lavfi', '-i', 'color=c=0xFF0000:s=80x92:r=15:d=0.4',
    '-filter_complex', '[0:v][1:v]overlay=0:0,format=rgb24,crop=161:91:0:0',
    '-c:v', 'png',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeOddDimensionMov failed: ${res.stderr}`);
}

async function makeSolidPng(
  ffmpeg: string,
  outFile: string,
  width: number,
  height: number,
  color: string,
): Promise<void> {
  const exec = createExec();
  const res = await exec(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:d=0.1`,
    '-frames:v', '1',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeSolidPng failed: ${res.stderr}`);
}

async function makeHalfMaskPng(ffmpeg: string, outFile: string, width = 160, height = 90): Promise<void> {
  const exec = createExec();
  const res = await exec(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:d=0.1`,
    '-f', 'lavfi', '-i', `color=c=white:s=${Math.floor(width / 2)}x${height}:d=0.1`,
    '-filter_complex', '[0:v][1:v]overlay=0:0,format=gray',
    '-frames:v', '1',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeHalfMaskPng failed: ${res.stderr}`);
}

async function sampleGrayPixel(ffmpeg: string, filePath: string, width: number, x: number, y: number): Promise<number> {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(ffmpeg, [
    '-v', 'error',
    '-i', filePath,
    '-frames:v', '1',
    '-vf', 'scale=out_range=pc,format=gray',
    '-f', 'rawvideo',
    '-',
  ]);
  if (res.status !== 0) throw new Error(`sampleGrayPixel failed: ${res.stderr.toString()}`);
  return res.stdout[y * width + x] ?? -1;
}

async function sampleRgbaPixel(
  ffmpeg: string,
  filePath: string,
  width: number,
  x: number,
  y: number,
  decoderArgs: string[] = [],
): Promise<[number, number, number, number]> {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(ffmpeg, [
    '-v', 'error',
    ...decoderArgs,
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

async function sampleRgbPixel(
  ffmpeg: string,
  filePath: string,
  width: number,
  x: number,
  y: number,
  atS = 0.2,
): Promise<[number, number, number]> {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(ffmpeg, [
    '-v', 'error',
    '-ss', String(atS),
    '-i', filePath,
    '-frames:v', '1',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ]);
  if (res.status !== 0) throw new Error(`sampleRgbPixel failed: ${res.stderr.toString()}`);
  const offset = (y * width + x) * 3;
  return [res.stdout[offset] ?? -1, res.stdout[offset + 1] ?? -1, res.stdout[offset + 2] ?? -1];
}

describe('Phase 3: Subject matting unit logic', () => {
  it('normalizes key color presets and hex values and rejects invalid input', () => {
    expect(normalizeKeyColor('green')).toBe('0x00FF00');
    expect(normalizeKeyColor('BlueScreen')).toBe('0x0000FF');
    expect(normalizeKeyColor('#12ab34')).toBe('0x12AB34');
    expect(normalizeKeyColor('0x00ff88')).toBe('0x00FF88');
    expect(normalizeKeyColor('ff00ff')).toBe('0xFF00FF');
    expect(() => normalizeKeyColor('red;scale=1:1')).toThrow(/--key-color/);
    expect(() => normalizeKeyColor('#123')).toThrow(/--key-color/);
  });

  it('builds chroma, float luma, and integer luma matte filters with padding, feather, and invert', () => {
    const chroma = buildKeyMatteFilter({
      mode: 'chroma',
      keyColor: '0x00FF00',
      similarity: 0.3,
      blend: 0.08,
      lumaThreshold: 0.1,
      lumaTolerance: 0.1,
      feather: 1.5,
      invert: true,
    });
    expect(chroma).toBe(
      'format=rgba,colorkey=0x00FF00:0.3:0.08,alphaextract,gblur=sigma=1.5,negate,pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black,scale=in_range=pc:out_range=pc,format=yuvj420p',
    );

    const luma = buildKeyMatteFilter({
      mode: 'luma',
      similarity: 0.3,
      blend: 0.05,
      lumaThreshold: 0.12,
      lumaTolerance: 0.15,
      feather: 0,
      invert: false,
    });
    expect(luma).toBe(
      'scale=out_range=pc,format=yuva444p,lumakey=threshold=0.12:tolerance=0.15:softness=0.05,alphaextract,pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black,scale=in_range=pc:out_range=pc,format=yuvj420p',
    );

    const lumaInt = buildKeyMatteFilter({
      mode: 'luma',
      similarity: 0.3,
      blend: 0.1,
      lumaThreshold: 0.2,
      lumaTolerance: 0.1,
      lumakeyIntScale: true,
      feather: 0,
      invert: false,
    });
    expect(lumaInt).toContain('lumakey=threshold=51:tolerance=26:softness=26');
  });

  it('parses BAYAAN_MATTE_CMD safely including --flag="{input}", escaped quotes, unclosed quotes, and single-pass substitution', () => {
    const parsed = buildMatteCommandArgv(
      'python3 "/path with spaces/matte.py" --in="{input}" --out=\'{output}\' --size {width}x{height} --fps {fps}',
      { input: '/tmp/{output}_take.mp4', output: '/tmp/out.mp4', width: 1920, height: 1080, fps: '30000/1001' },
    );
    expect(parsed.command).toBe('python3');
    // Single-pass substitution must NOT re-expand `{output}` inside the input filename!
    expect(parsed.args).toEqual([
      '/path with spaces/matte.py',
      '--in=/tmp/{output}_take.mp4',
      '--out=/tmp/out.mp4',
      '--size',
      '1920x1080',
      '--fps',
      '30000/1001',
    ]);
    expect(() => buildMatteCommandArgv('tool --in "{input} --out {output}', { input: 'a', output: 'b', width: 10, height: 10, fps: 30 })).toThrow(
      /unclosed/i,
    );
    expect(() => buildMatteCommandArgv('', { input: 'a', output: 'b', width: 10, height: 10, fps: 30 })).toThrow(/empty/);
    expect(() => buildMatteCommandArgv('matte --in {input}', { input: 'a', output: 'b', width: 10, height: 10, fps: 30 })).toThrow(
      /\{input\} and \{output\}/,
    );
    expect(() => buildMatteCommandArgv('matte\x00 {input} {output}', { input: 'a', output: 'b', width: 10, height: 10, fps: 30 })).toThrow(
      /control characters/,
    );
  });

  it('picks resolution-appropriate RVM downsample ratios', () => {
    expect(recommendedRvmDownsample(3840, 2160)).toBe(0.15);
    expect(recommendedRvmDownsample(1920, 1080)).toBe(0.25);
    expect(recommendedRvmDownsample(1280, 720)).toBe(0.4);
    expect(recommendedRvmDownsample(640, 360)).toBe(0.6);
  });

  it('validates overlay matte + fit schema in resolveEditGraph', async () => {
    const dir = await makeTempDir();
    const resolved = await resolveEditGraph(
      {
        clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 4 }],
        overlays: [
          {
            id: 'fg',
            src: 'media/speaker.mp4',
            atS: 0,
            inS: 1.5,
            durationS: 3,
            fit: 'cover',
            matte: { src: 'out/speaker-matte.mp4' },
          },
        ],
      },
      dir,
    );
    expect(resolved.overlays[0]?.fit).toBe('cover');
    expect(resolved.overlays[0]?.matte).toEqual({
      src: 'out/speaker-matte.mp4',
      absSrc: path.join(dir, 'out/speaker-matte.mp4'),
      kind: 'video',
      inS: 1.5,
      invert: false,
    });

    await expect(
      resolveEditGraph(
        {
          clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 4 }],
          overlays: [
            { id: 'fg', src: 'media/speaker.mp4', atS: 0, matte: { src: '../escape.mp4' } },
          ],
        },
        dir,
      ),
    ).rejects.toThrow(/project-relative/);

    await expect(
      resolveEditGraph(
        {
          clips: [{ id: 'bg', src: 'media/bg.mp4', durationS: 4 }],
          overlays: [
            { id: 'fg', src: 'media/speaker.mp4', atS: 0, matte: { src: 'mask.png', kind: 'image', inS: 2 } },
          ],
        },
        dir,
      ),
    ).rejects.toThrow(/non-zero inS/);
  });

  it('uses scale2ref, BT.709 matrix, and opacity AFTER alphamerge in buildCompositeFilterGraph', async () => {
    const dir = await makeTempDir();
    const resolved = await resolveEditGraph(
      {
        width: 320,
        height: 180,
        fps: 30,
        clips: [{ id: 'bg', src: 'bg.mp4', durationS: 2 }],
        overlays: [
          {
            id: 'fg',
            src: 'fg.mp4',
            atS: 0.5,
            durationS: 1,
            fit: 'cover',
            opacity: 0.5,
            matte: { src: 'matte.mp4', invert: true },
          },
        ],
      },
      dir,
    );
    const graph = buildCompositeFilterGraph(resolved, { hasXfade: true, clipHasAudio: [false] });
    expect(graph.filterComplex).toContain('scale=in_color_matrix=bt709:out_color_matrix=bt709,format=rgba');
    expect(graph.filterComplex).toContain('[ovm_pre0][ovfg0]scale2ref=w=iw:h=ih[ovm_s0][ovfg_s0]');
    expect(graph.filterComplex).toContain('[ovm_s0]scale=out_range=pc,format=gray,negate');
    expect(graph.filterComplex).toContain('[ovfg_s0][ovm0]alphamerge,colorchannelmixer=aa=0.5');
  });
});

describe('Phase 3: Real-media cutout, odd dimensions, VP9/ProRes fg-out & sandwich compositing', () => {
  it('extracts full-range matte + ProRes 4444 .mov & VP9 .webm alpha foregrounds with verified RGBA pixels and despill', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const { path: ffprobe } = await resolveFfprobe();
    const input = path.join(dir, 'speaker.mp4');
    // Subject has genuine green spill (0x80C860: G=200 > avg(R=128,B=96)=112) on pure greenscreen (0x00FF00)
    // so colorkey keeps the subject opaque while --despill green visibly lowers G!
    await makeSubjectOnBackdropMp4(ffmpeg, input, { subjectHex: '0x80C860', backdropHex: '0x00FF00' });

    const resMov = await generateCutout(
      input,
      {
        out: 'out/matte.mp4',
        backend: 'chroma',
        keyColor: 'green',
        fgOut: 'out/fg.mov',
        despill: 'green',
        project: dir,
      },
      { cwd: dir },
    );

    expect(resMov.ok).toBe(true);
    expect(resMov.backend).toBe('chroma');
    expect(resMov.range).toBe('full');
    expect(resMov.fgOut).toBe('out/fg.mov');

    const mattePath = path.join(dir, 'out/matte.mp4');
    const fgMovPath = path.join(dir, 'out/fg.mov');
    expect(await sampleGrayPixel(ffmpeg, mattePath, 160, 40, 45)).toBeGreaterThanOrEqual(245);
    expect(await sampleGrayPixel(ffmpeg, mattePath, 160, 120, 45)).toBeLessThanOrEqual(10);

    // Sample actual RGBA pixels of ProRes 4444 .mov foreground: left opaque (A>=245), right transparent (A<=10).
    const movSubj = await sampleRgbaPixel(ffmpeg, fgMovPath, 160, 40, 45);
    const movBg = await sampleRgbaPixel(ffmpeg, fgMovPath, 160, 120, 45);
    expect(movSubj[3]).toBeGreaterThanOrEqual(245);
    expect(movBg[3]).toBeLessThanOrEqual(10);

    // Also test --fg-out with .webm (VP9 alpha, NO despill) and verify VP9 alpha bytes + despill reduced green channel!
    const resWebm = await generateCutout(
      input,
      {
        out: 'out/matte-webm.mp4',
        backend: 'chroma',
        keyColor: '#00FF00',
        fgOut: 'out/fg.webm',
        despill: 'none',
        project: dir,
      },
      { cwd: dir },
    );
    expect(resWebm.fgOut).toBe('out/fg.webm');
    const fgWebmPath = path.join(dir, 'out/fg.webm');
    const exec = createExec();
    const probeWebm = await exec(ffprobe, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-print_format', 'json', fgWebmPath,
    ]);
    expect((JSON.parse(probeWebm.stdout) as { streams: Array<{ codec_name: string }> }).streams[0]?.codec_name).toBe('vp9');
    const webmSubj = await sampleRgbaPixel(ffmpeg, fgWebmPath, 160, 40, 45, ['-c:v', 'libvpx-vp9']);
    const webmBg = await sampleRgbaPixel(ffmpeg, fgWebmPath, 160, 120, 45, ['-c:v', 'libvpx-vp9']);
    expect(webmSubj[3]).toBeGreaterThanOrEqual(245);
    expect(webmBg[3]).toBeLessThanOrEqual(10);
    // Despill=green on fg.mov must substantially suppress green spill compared to non-despilled fg.webm!
    expect(webmSubj[1] - movSubj[1]).toBeGreaterThan(30);

    // Verify --invert flips matte polarity cleanly.
    await generateCutout(
      input,
      { out: 'out/matte-inv.mp4', backend: 'chroma', keyColor: '#00FF00', invert: true, project: dir },
      { cwd: dir },
    );
    expect(await sampleGrayPixel(ffmpeg, path.join(dir, 'out/matte-inv.mp4'), 160, 40, 45)).toBeLessThanOrEqual(10);
    expect(await sampleGrayPixel(ffmpeg, path.join(dir, 'out/matte-inv.mp4'), 160, 120, 45)).toBeGreaterThanOrEqual(245);
  });

  it('handles odd-dimension (161x91) input clips cleanly across chroma, luma, and --fg-out', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const oddClip = path.join(dir, 'odd.mov');
    await makeOddDimensionMov(ffmpeg, oddClip);

    const res = await generateCutout(
      oddClip,
      {
        out: 'out/odd-matte.mp4',
        backend: 'chroma',
        keyColor: 'green',
        fgOut: 'out/odd-fg.webm',
        project: dir,
      },
      { cwd: dir },
    );
    expect(res.ok).toBe(true);
    expect(res.width % 2).toBe(0);
    expect(res.height % 2).toBe(0);
    expect(res.width).toBeGreaterThanOrEqual(162);
    expect(res.height).toBeGreaterThanOrEqual(92);
    expect((await stat(path.join(dir, 'out/odd-fg.webm'))).size).toBeGreaterThan(0);
  });

  it('extracts a grayscale matte via luma keying on dark studio backdrops', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const input = path.join(dir, 'studio.mp4');
    await makeSubjectOnBackdropMp4(ffmpeg, input, { subjectHex: '0xFFFFFF', backdropHex: '0x000000' });

    const res = await generateCutout(
      input,
      { out: 'out/luma-matte.mp4', backend: 'luma', lumaThreshold: '0.1', lumaTolerance: '0.1', project: dir },
      { cwd: dir },
    );
    expect(res.backend).toBe('luma');
    const mattePath = path.join(dir, 'out/luma-matte.mp4');
    expect(await sampleGrayPixel(ffmpeg, mattePath, 160, 40, 45)).toBeGreaterThanOrEqual(245);
    expect(await sampleGrayPixel(ffmpeg, mattePath, 160, 120, 45)).toBeLessThanOrEqual(10);
  });

  it('runs custom BAYAAN_MATTE_CMD safely and handles all custom failure modes with temp cleanup', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const input = path.join(dir, 'input.mp4');
    await makeSubjectOnBackdropMp4(ffmpeg, input, {
      subjectHex: '0xFF0000',
      backdropHex: '0x00FF00',
      durationS: 1.0,
    });

    // Happy path with --from/--to trimming and --invert.
    const cmd = `"${ffmpeg}" -y -i "{input}" -vf "format=rgba,colorkey=0x00FF00:0.3:0.05,alphaextract,format=yuv420p" -c:v libx264 -crf 16 -an "{output}"`;
    const res = await generateCutout(
      input,
      { out: 'out/custom-matte.mp4', backend: 'auto', from: '0.2', to: '0.7', invert: true, project: dir },
      { cwd: dir, env: { ...process.env, BAYAAN_MATTE_CMD: cmd } },
    );
    expect(res.backend).toBe('custom');
    expect(res.duration).toBeGreaterThan(0.35);
    expect(await sampleGrayPixel(ffmpeg, path.join(dir, 'out/custom-matte.mp4'), 160, 40, 45)).toBeLessThanOrEqual(10);
    expect(await sampleGrayPixel(ffmpeg, path.join(dir, 'out/custom-matte.mp4'), 160, 120, 45)).toBeGreaterThanOrEqual(245);

    // Failure 1: unset BAYAAN_MATTE_CMD with --backend custom (MissingDependencyError exit 2).
    await expect(
      generateCutout(input, { out: 'out/c1.mp4', backend: 'custom', project: dir }, { cwd: dir, env: { PATH: process.env.PATH } }),
    ).rejects.toThrow(/BAYAAN_MATTE_CMD/);

    // Failure 2: non-zero exit code from BAYAAN_MATTE_CMD.
    await expect(
      generateCutout(
        input,
        { out: 'out/c2.mp4', backend: 'custom', project: dir },
        {
          cwd: dir,
          env: { ...process.env, BAYAAN_MATTE_CMD: `"${process.execPath}" -e "process.exit(7)" "{input}" "{output}"` },
        },
      ),
    ).rejects.toThrow(/exit 7/);

    // Failure 3: exit 0 without creating {output}.
    await expect(
      generateCutout(
        input,
        { out: 'out/c3.mp4', backend: 'custom', project: dir },
        {
          cwd: dir,
          env: { ...process.env, BAYAAN_MATTE_CMD: `"${process.execPath}" -e "0" "{input}" "{output}"` },
        },
      ),
    ).rejects.toThrow(/non-empty output file/);

    // Failure 4: exit 0 writing corrupt/non-video bytes to {output}.
    await expect(
      generateCutout(
        input,
        { out: 'out/c4.mp4', backend: 'custom', project: dir },
        {
          cwd: dir,
          env: {
            ...process.env,
            BAYAAN_MATTE_CMD: `"${process.execPath}" -e "require('fs').writeFileSync(process.argv[2], 'not-a-video')" "{input}" "{output}"`,
          },
        },
      ),
    ).rejects.toThrow(/unreadable or non-video/);

    // Verify no stale staged temp files were left behind in out/.
    const outEntries = await readdir(path.join(dir, 'out'));
    expect(outEntries.filter((f) => f.startsWith('.bayaan-cutout-'))).toEqual([]);
  });

  it('exercises mocked --backend rvm argv wiring, env forwarding, and error branches', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const input = path.join(dir, 'clip.mp4');
    await makeSubjectOnBackdropMp4(ffmpeg, input, { subjectHex: '0xFF0000', backdropHex: '0x00FF00', durationS: 1.0 });

    const fakeModel = path.join(dir, 'rvm_mobilenetv3_fp32.onnx');
    await writeFile(fakeModel, 'fake-onnx', 'utf8');

    // Create a tiny fake executable Python binary (Node script) that records its argv and writes a valid matte MP4!
    const fakePython = path.join(dir, 'fake-python.mjs');
    const argvLog = path.join(dir, 'py-argv.json');
    await writeFile(
      fakePython,
      `#!${process.execPath}\n` +
        `import { writeFileSync } from 'node:fs';\n` +
        `import { spawnSync } from 'node:child_process';\n` +
        `const args = process.argv.slice(2);\n` +
        `if (args[0] === '-c') process.exit(0);\n` +
        `writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args));\n` +
        `const outIdx = args.indexOf('--output') + 1;\n` +
        `const ffIdx = args.indexOf('--ffmpeg') + 1;\n` +
        `const r = spawnSync(args[ffIdx], ['-y', '-f', 'lavfi', '-i', 'color=c=white:s=160x90:r=15:d=0.5', '-vf', 'scale=in_range=pc:out_range=pc,format=yuvj420p', '-c:v', 'libx264', '-crf', '14', '-color_range', 'pc', '-x264-params', 'fullrange=on', args[outIdx]]);\n` +
        `process.exit(r.status ?? 1);\n`,
      'utf8',
    );
    await chmod(fakePython, 0o755);

    const res = await generateCutout(
      input,
      {
        out: 'out/rvm-matte.mp4',
        backend: 'rvm',
        downsample: '0.35',
        from: '0.1',
        to: '0.6',
        feather: '2',
        invert: true,
        crf: '16',
        project: dir,
      },
      {
        cwd: dir,
        env: { ...process.env, BAYAAN_RVM_MODEL: fakeModel, BAYAAN_PYTHON: fakePython },
      },
    );

    expect(res.backend).toBe('rvm');
    expect(res.ok).toBe(true);
    const recorded = JSON.parse(await readFile(argvLog, 'utf8')) as string[];
    expect(recorded[0]).toMatch(/rvm_onnx\.py$/);
    expect(recorded).toContain('--model');
    expect(recorded).toContain(fakeModel);
    expect(recorded).toContain('--downsample');
    expect(recorded).toContain('0.35');
    expect(recorded).toContain('--from-s');
    expect(recorded).toContain('0.1');
    expect(recorded).toContain('--duration-s');
    expect(recorded).toContain('0.5');
    expect(recorded).toContain('--feather');
    expect(recorded).toContain('2');
    expect(recorded).toContain('--invert');
    expect(recorded).toContain('--crf');
    expect(recorded).toContain('16');

    // Missing Python (invalid BAYAAN_PYTHON)
    await expect(
      generateCutout(
        input,
        { out: 'out/rvm-fail1.mp4', backend: 'rvm', project: dir },
        { cwd: dir, env: { PATH: '', BAYAAN_RVM_MODEL: fakeModel, BAYAAN_PYTHON: '/no/such/python' } },
      ),
    ).rejects.toThrow(/Python 3/);

    // Invalid model extension (non-.onnx)
    const badModel = path.join(dir, 'not-onnx.txt');
    await writeFile(badModel, 'x', 'utf8');
    await expect(
      generateCutout(
        input,
        { out: 'out/rvm-fail2.mp4', backend: 'rvm', project: dir },
        { cwd: dir, env: { PATH: process.env.PATH, BAYAAN_RVM_MODEL: badModel, BAYAAN_PYTHON: fakePython } },
      ),
    ).rejects.toThrow(/\.onnx/);
  });

  it('composites sandwich edits (video matte, inverted matte, PNG image matte, fit:cover, 50% opacity, EOF guard & export warnings)', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const speaker = path.join(dir, 'speaker.mp4');
    const banner = path.join(dir, 'banner.png');
    const staticMask = path.join(dir, 'mask.png');
    await makeSubjectOnBackdropMp4(ffmpeg, speaker, {
      width: 160,
      height: 90,
      subjectHex: '0xFF0000',
      backdropHex: '0x00FF00',
      durationS: 0.6,
    });
    await makeSolidPng(ffmpeg, banner, 160, 90, '0x0000FF');
    await makeHalfMaskPng(ffmpeg, staticMask, 160, 90);

    // Generate matte + a half-res matte + a short matte (0.2s) for EOF testing.
    await generateCutout(speaker, { out: 'matte.mp4', backend: 'chroma', keyColor: 'green', project: dir }, { cwd: dir });
    await generateCutout(
      speaker,
      { out: 'matte-short.mp4', backend: 'chroma', keyColor: 'green', to: '0.2', project: dir },
      { cwd: dir },
    );
    const exec = createExec();
    const halfMatte = path.join(dir, 'matte-half.mp4');
    await exec(ffmpeg, [
      '-y', '-i', path.join(dir, 'matte.mp4'),
      '-vf', 'scale=80:46:out_range=pc,format=yuvj420p',
      '-c:v', 'libx264', '-crf', '14', '-color_range', 'pc', '-x264-params', 'fullrange=on',
      halfMatte,
    ]);

    // 1. Sandwich composite with half-res matte + fit: 'cover'.
    const editPath = path.join(dir, 'edit.json');
    await writeFile(
      editPath,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.6 }],
        overlays: [
          { id: 'banner', src: 'banner.png', kind: 'image', atS: 0, durationS: 0.6 },
          { id: 'subject', src: 'speaker.mp4', atS: 0, durationS: 0.6, fit: 'cover', matte: { src: 'matte-half.mp4' } },
        ],
      }),
      'utf8',
    );
    const comp = await compositeEdit({ edit: 'edit.json', out: 'out/sandwich.mp4', project: dir }, { cwd: dir });
    expect(comp.ok).toBe(true);
    const leftRgb = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich.mp4'), 160, 40, 45);
    const rightRgb = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich.mp4'), 160, 120, 45);
    expect(leftRgb[0]).toBeGreaterThan(210);
    expect(leftRgb[2]).toBeLessThan(35);
    expect(rightRgb[0]).toBeLessThan(35);
    expect(rightRgb[2]).toBeGreaterThan(210);

    // 2. Inverted matte flips left (now BLUE banner visible) and right (now GREEN subject-backdrop visible)!
    const editInvPath = path.join(dir, 'edit-inv.json');
    await writeFile(
      editInvPath,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.6 }],
        overlays: [
          { id: 'banner', src: 'banner.png', kind: 'image', atS: 0, durationS: 0.6 },
          { id: 'subject', src: 'speaker.mp4', atS: 0, durationS: 0.6, matte: { src: 'matte.mp4', invert: true } },
        ],
      }),
      'utf8',
    );
    await compositeEdit({ edit: 'edit-inv.json', out: 'out/sandwich-inv.mp4', project: dir }, { cwd: dir });
    const invLeft = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich-inv.mp4'), 160, 40, 45);
    const invRight = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich-inv.mp4'), 160, 120, 45);
    expect(invLeft[2]).toBeGreaterThan(210);
    expect(invRight[1]).toBeGreaterThan(200);

    // 3. Still grayscale PNG image matte (kind: 'image').
    const editPngMask = path.join(dir, 'edit-png-matte.json');
    await writeFile(
      editPngMask,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.6 }],
        overlays: [
          { id: 'banner', src: 'banner.png', kind: 'image', atS: 0, durationS: 0.6 },
          { id: 'subject', src: 'speaker.mp4', atS: 0, durationS: 0.6, matte: { src: 'mask.png', kind: 'image' } },
        ],
      }),
      'utf8',
    );
    await compositeEdit({ edit: 'edit-png-matte.json', out: 'out/sandwich-png.mp4', project: dir }, { cwd: dir });
    const pngLeft = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich-png.mp4'), 160, 40, 45);
    const pngRight = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich-png.mp4'), 160, 120, 45);
    expect(pngLeft[0]).toBeGreaterThan(210);
    expect(pngRight[2]).toBeGreaterThan(210);

    // 4. Opacity 0.5 applies AFTER alphamerge (left half blends RED + BLUE into purple).
    const editHalfOpacity = path.join(dir, 'edit-opacity.json');
    await writeFile(
      editHalfOpacity,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.6 }],
        overlays: [
          { id: 'banner', src: 'banner.png', kind: 'image', atS: 0, durationS: 0.6 },
          { id: 'subject', src: 'speaker.mp4', atS: 0, durationS: 0.6, opacity: 0.5, matte: { src: 'matte.mp4' } },
        ],
      }),
      'utf8',
    );
    await compositeEdit({ edit: 'edit-opacity.json', out: 'out/sandwich-50.mp4', project: dir }, { cwd: dir });
    const blendedRgb = await sampleRgbPixel(ffmpeg, path.join(dir, 'out/sandwich-50.mp4'), 160, 40, 45);
    expect(blendedRgb[0]).toBeGreaterThan(90);
    expect(blendedRgb[0]).toBeLessThan(170);
    expect(blendedRgb[2]).toBeGreaterThan(90);
    expect(blendedRgb[2]).toBeLessThan(170);

    // 5. Shorter video matte EOF rejection.
    const editShortMatte = path.join(dir, 'edit-short-matte.json');
    await writeFile(
      editShortMatte,
      JSON.stringify({
        version: 1,
        width: 160,
        height: 90,
        fps: 15,
        clips: [{ id: 'base', src: 'speaker.mp4', durationS: 0.6 }],
        overlays: [
          { id: 'subject', src: 'speaker.mp4', atS: 0, durationS: 0.6, matte: { src: 'matte-short.mp4' } },
        ],
      }),
      'utf8',
    );
    await expect(
      compositeEdit({ edit: 'edit-short-matte.json', out: 'out/short.mp4', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/exceeding matte duration/i);

    // 6. --engine melt accepts per-overlay luma matte edits and emits a matte sub-tractor in MLT XML.
    const fakeMelt = path.join(dir, 'fake-melt');
    await writeFile(fakeMelt, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    let capturedMltXml = '';
    const realExec = createExec();
    const meltMatteRes = await compositeEdit(
      { edit: 'edit.json', out: 'out/melt.mp4', engine: 'melt', project: dir },
      {
        cwd: dir,
        engineDetect: { env: { BAYAAN_MELT: fakeMelt } },
        exec: async (bin, args, opts) => {
          if (bin === fakeMelt) {
            if (args[0] === '-version') return { exitCode: 0, stdout: 'melt 7.42.0', stderr: '' };
            const mltFile = args.find((a) => a.endsWith('.mlt'))!;
            capturedMltXml = await readFile(mltFile, 'utf8');
            const targetArg = args.find((a) => a.startsWith('target='))!;
            await writeFile(targetArg.slice('target='.length), await readFile(path.join(dir, 'out/sandwich.mp4')));
            return { exitCode: 0, stdout: '', stderr: '' };
          }
          return realExec(bin, args, opts);
        },
      },
    );
    expect(meltMatteRes.engine).toBe('melt');
    expect(capturedMltXml).toContain('<tractor id="overlay_matte_tractor_');
    expect(capturedMltXml).toContain('<property name="mlt_service">matte</property>');

    // 7. exportOtio preserves metadata.bayaan.matte and emits warning; exportMlt binds matte natively without warning.
    const otioRes = await exportOtio({ edit: 'edit.json', out: 'out/timeline.otio', project: dir }, { cwd: dir });
    expect(otioRes.warnings?.[0]).toMatch(/metadata\.bayaan\.matte/);
    const otioJson = await readFile(path.join(dir, 'out/timeline.otio'), 'utf8');
    expect(otioJson).toContain('matte-half.mp4');
    const mltRes = await exportMlt({ edit: 'edit.json', out: 'out/project.kdenlive', project: dir }, { cwd: dir });
    expect(mltRes.warnings).toBeUndefined();
    const mltXml = await readFile(path.join(dir, 'out/project.kdenlive'), 'utf8');
    expect(mltXml).toContain('<property name="mlt_service">matte</property>');
  });

  it('validates cutout flags, doctor branches, and built CLI subprocess exit codes (0, 1, 2)', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const input = path.join(dir, 'clip.mp4');
    await makeSubjectOnBackdropMp4(ffmpeg, input, { subjectHex: '0xFF0000', backdropHex: '0x00FF00' });

    // Validation guards: --to 0, --to <= --from, --from >= duration, same-file overwrite, chroma without key-color.
    await expect(generateCutout(input, { out: 'out/a.mp4', backend: 'luma', to: '0', project: dir }, { cwd: dir })).rejects.toThrow(/--to/);
    await expect(
      generateCutout(input, { out: 'out/a.mp4', backend: 'luma', from: '0.4', to: '0.3', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/--to/);
    await expect(
      generateCutout(input, { out: 'out/a.mp4', backend: 'luma', from: '5', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/beyond input video duration/);
    await expect(generateCutout(input, { out: 'clip.mp4', backend: 'luma', project: dir }, { cwd: dir })).rejects.toThrow(/overwrite/);
    await expect(
      generateCutout(input, { out: 'out/same.mov', fgOut: 'out/same.mov', backend: 'luma', project: dir }, { cwd: dir }),
    ).rejects.toThrow(/different path/);
    await expect(generateCutout(input, { out: 'out/a.mp4', backend: 'chroma', project: dir }, { cwd: dir })).rejects.toThrow(/--key-color/);

    // --despill without --fg-out emits warning cleanly.
    const warnRes = await generateCutout(
      input,
      { out: 'out/warn.mp4', backend: 'chroma', keyColor: 'green', despill: 'green', project: dir },
      { cwd: dir },
    );
    expect(warnRes.warnings[0]).toMatch(/--despill only affects --fg-out/);

    // Doctor reports malformed BAYAAN_MATTE_CMD and missing/invalid BAYAAN_RVM_MODEL accurately!
    const badCaps = await detectMattingCapabilities({
      env: { PATH: process.env.PATH, BAYAAN_MATTE_CMD: 'tool --in "{input}"', BAYAAN_RVM_MODEL: '/no/such/model.onnx' },
    });
    expect(badCaps.customCmdSet).toBe(true);
    expect(badCaps.customCmdError).toMatch(/\{output\}/);
    expect(badCaps.rvmModelPath).toBe('/no/such/model.onnx');
    expect(badCaps.rvmModelFound).toBe(false);

    const lines: string[] = [];
    const doctorOut = createOutput({ json: false });
    doctorOut.info = (msg: string) => lines.push(msg);
    await runDoctor(doctorOut, {
      cwd: dir,
      mattingDetect: {
        env: { PATH: '', BAYAAN_MATTE_CMD: 'broken-cmd', BAYAAN_RVM_MODEL: '/no/such/model.onnx' },
      },
    });
    expect(lines.some((l) => l.includes('BAYAAN_MATTE_CMD invalid'))).toBe(true);
    expect(lines.some((l) => l.includes('BAYAAN_RVM_MODEL invalid or not found'))).toBe(true);

    const report = await collectDoctorReport({ cwd: dir });
    expect(report.filters.optional.despill).toBe(true);
    expect(report.filters.optional.scale2ref).toBe(true);

    // Built CLI subprocess checks: exit 0 (chroma), exit 1 (bad key-color), exit 2 (unconfigured auto).
    const okRun = await execa(
      process.execPath,
      [cliPath, 'cutout', input, '--out', 'out/cli.mp4', '--backend', 'chroma', '--key-color', 'green', '--project', dir, '--json'],
      { reject: false },
    );
    expect(okRun.exitCode, okRun.stderr).toBe(0);
    expect(JSON.parse(okRun.stdout)).toMatchObject({ ok: true, backend: 'chroma', range: 'full' });

    const usageRun = await execa(
      process.execPath,
      [cliPath, 'cutout', input, '--out', 'out/bad.mp4', '--backend', 'chroma', '--key-color', 'nothex', '--project', dir, '--json'],
      { reject: false },
    );
    expect(usageRun.exitCode).toBe(1);
    expect(JSON.parse(usageRun.stdout)).toMatchObject({ ok: false, exitCode: 1 });

    const missingRun = await execa(
      process.execPath,
      [cliPath, 'cutout', input, '--out', 'out/auto.mp4', '--project', dir, '--json'],
      {
        env: { PATH: process.env.PATH ?? '', BAYAAN_MATTE_CMD: '', BAYAAN_RVM_MODEL: '' },
        extendEnv: false,
        reject: false,
      },
    );
    expect(missingRun.exitCode).toBe(2);
    expect(JSON.parse(missingRun.stdout)).toMatchObject({ ok: false, exitCode: 2 });

    // In-process runCutout helper smoke check.
    const quietOut = createOutput({ json: true });
    quietOut.result = () => undefined;
    expect(await runCutout(input, { out: 'out/runner.mp4', backend: 'luma', project: dir }, quietOut, { cwd: dir })).toBe(0);
  });
});

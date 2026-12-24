import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, MissingDependencyError, type ExitCodeValue } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { probeMedia } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';
import { assertLocalVideoInput } from './analyze.js';

const MAX_LUT_BYTES = 64 * 1024 * 1024;
const FLOAT_TOKEN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MP4_COPY_AUDIO_CODECS = new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac', 'opus']);

export interface GradeOptions {
  out: string;
  lut?: string;
  intensity?: string;
  grain?: string;
  vignette?: string;
  contrast?: string;
  saturation?: string;
  crf?: string;
}

export interface GradeDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

export const gradeResultSchema = z.object({
  ok: z.literal(true),
  input: z.string(),
  out: z.string(),
  lut: z.string().nullable(),
  intensity: z.number(),
  grain: z.number(),
  vignette: z.number(),
  contrast: z.number(),
  saturation: z.number(),
  crf: z.number().int(),
  duration: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  warnings: z.array(z.string()),
});

export type GradeResult = z.infer<typeof gradeResultSchema>;

export interface ValidatedCubeLut {
  size: number;
  normalized: string;
}

function stripInlineComment(line: string): string {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === '#' && !inQuotes) return line.slice(0, i).trim();
  }
  return line.trim();
}

function parseFloatList(tokens: string[], count: number, label: string, lineNumber: number, sourceLabel: string): number[] {
  if (tokens.length !== count || !tokens.every((t) => FLOAT_TOKEN.test(t) && Number.isFinite(Number(t)))) {
    throw new BayaanError(`Malformed ${label} on line ${lineNumber} of .cube LUT ${sourceLabel}.`);
  }
  return tokens.map(Number);
}

/**
 * Validates a `.cube` 3D LUT file, strips BOM/inline comments, normalizes CRLF to LF,
 * translates `LUT_3D_INPUT_RANGE` into `DOMAIN_MIN`/`DOMAIN_MAX` (FFmpeg `lut3d` compatibility),
 * and rejects 1D-only, hybrid 1D+3D, or malformed LUTs without echoing file contents.
 */
export function validateCubeLut(content: string, sourceLabel: string): ValidatedCubeLut {
  const normalizedLines: string[] = [];
  let size3d: number | null = null;
  let has1d = false;
  let domainMin: number[] | null = null;
  let domainMax: number[] | null = null;
  let triplets = 0;

  const cleaned = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n');

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNumber = idx + 1;
    const line = stripInlineComment(lines[idx]!);
    if (!line) continue;

    if (/^LUT_1D_SIZE\b/i.test(line)) {
      has1d = true;
      continue;
    }

    const match3d = /^LUT_3D_SIZE\s+(\d+)$/i.exec(line);
    if (match3d) {
      if (size3d !== null) {
        throw new BayaanError(`Duplicate LUT_3D_SIZE header on line ${lineNumber} of .cube LUT ${sourceLabel}.`);
      }
      size3d = Number.parseInt(match3d[1]!, 10);
      if (!Number.isInteger(size3d) || size3d < 2 || size3d > 129) {
        throw new BayaanError(`Invalid LUT_3D_SIZE (${match3d[1]}) in ${sourceLabel}; expected an integer between 2 and 129.`);
      }
      normalizedLines.push(`LUT_3D_SIZE ${size3d}`);
      continue;
    }

    if (/^TITLE\b/i.test(line)) {
      normalizedLines.push(line);
      continue;
    }

    if (/^DOMAIN_MIN\b/i.test(line)) {
      const vals = parseFloatList(line.split(/\s+/).slice(1), 3, 'DOMAIN_MIN', lineNumber, sourceLabel);
      domainMin = vals;
      normalizedLines.push(`DOMAIN_MIN ${vals.join(' ')}`);
      continue;
    }

    if (/^DOMAIN_MAX\b/i.test(line)) {
      const vals = parseFloatList(line.split(/\s+/).slice(1), 3, 'DOMAIN_MAX', lineNumber, sourceLabel);
      domainMax = vals;
      normalizedLines.push(`DOMAIN_MAX ${vals.join(' ')}`);
      continue;
    }

    if (/^LUT_3D_INPUT_RANGE\b/i.test(line)) {
      const [lo, hi] = parseFloatList(line.split(/\s+/).slice(1), 2, 'LUT_3D_INPUT_RANGE', lineNumber, sourceLabel) as [number, number];
      if (lo >= hi) {
        throw new BayaanError(`Invalid LUT_3D_INPUT_RANGE on line ${lineNumber} of ${sourceLabel}: min must be < max.`);
      }
      domainMin = [lo, lo, lo];
      domainMax = [hi, hi, hi];
      normalizedLines.push(`DOMAIN_MIN ${lo} ${lo} ${lo}`);
      normalizedLines.push(`DOMAIN_MAX ${hi} ${hi} ${hi}`);
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length === 3 && parts.every((p) => FLOAT_TOKEN.test(p) && Number.isFinite(Number(p)))) {
      triplets += 1;
      normalizedLines.push(parts.join(' '));
      continue;
    }
    throw new BayaanError(`Malformed or unsupported entry on line ${lineNumber} of .cube LUT ${sourceLabel}.`);
  }

  if (has1d && size3d !== null) {
    throw new BayaanError(`Unsupported hybrid 1D+3D .cube LUT (${sourceLabel}); provide a pure 3D .cube LUT.`);
  }
  if (size3d === null) {
    throw new BayaanError(
      has1d
        ? `Unsupported 1D-only .cube LUT (${sourceLabel}); provide a 3D .cube LUT with LUT_3D_SIZE.`
        : `Missing LUT_3D_SIZE header in .cube LUT: ${sourceLabel}.`,
    );
  }
  if (domainMin && domainMax) {
    for (let c = 0; c < 3; c++) {
      if (domainMin[c]! >= domainMax[c]!) {
        throw new BayaanError(`Invalid DOMAIN_MIN/DOMAIN_MAX in .cube LUT ${sourceLabel}: min must be < max.`);
      }
    }
  }
  const expected = size3d ** 3;
  if (triplets !== expected) {
    throw new BayaanError(
      `Malformed 3D .cube LUT (${sourceLabel}): LUT_3D_SIZE ${size3d} expects ${expected} RGB entries, found ${triplets}.`,
    );
  }
  return { size: size3d, normalized: `${normalizedLines.join('\n')}\n` };
}

function parseBoundedNumber(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  if (raw.trim() === '') {
    throw new BayaanError(`--${name} must be a number between ${min} and ${max} (got empty value).`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new BayaanError(`--${name} must be a number between ${min} and ${max} (got ${raw}).`);
  }
  return value;
}

export interface GradeFilterGraph {
  filterComplex: string;
  outputPad: string;
  requiredFilters: string[];
}

/**
 * Builds an explicit 16-bit planar RGB (`gbrp16le`) + BT.709 grading graph.
 * Expects any `.cube` file to be staged as `grade.cube` in the FFmpeg working directory so
 * Windows drive letters (`C:\...`) never enter the filtergraph option parser.
 */
export function buildGradeFilterGraph(params: {
  hasLut: boolean;
  intensity: number;
  grain: number;
  vignette: number;
  contrast: number;
  saturation: number;
  padEven?: boolean;
  inColorMatrix?: 'bt709' | 'bt601';
  inRange?: 'tv' | 'pc';
}): GradeFilterGraph {
  const requiredFilters = ['scale'];
  const chains: string[] = [];
  const inMatrix = params.inColorMatrix ?? 'bt709';
  const inRange = params.inRange ?? 'tv';
  const applyLut = params.hasLut && params.intensity > 0;

  const prepSteps: string[] = [];
  if (params.padEven) {
    requiredFilters.push('pad');
    prepSteps.push('pad=ceil(iw/2)*2:ceil(ih/2)*2');
  }

  let current = 'v_in';
  if (applyLut) {
    // Enter full-range 16-bit planar RGB (`gbrp16le`) for lut3d + blend without 8-bit quantization.
    prepSteps.push(`scale=in_color_matrix=${inMatrix}:in_range=${inRange}:out_range=full`, 'format=gbrp16le');
    chains.push(`[0:v:0]${prepSteps.join(',')}[${current}]`);
    requiredFilters.push('lut3d');
    if (params.intensity >= 0.999) {
      chains.push(`[${current}]lut3d=file=grade.cube:interp=tetrahedral[lut_out]`);
      current = 'lut_out';
    } else {
      requiredFilters.push('split', 'blend');
      const alpha = roundSeconds(params.intensity, 4);
      chains.push(`[${current}]split=2[lut_orig][lut_src]`);
      chains.push('[lut_src]lut3d=file=grade.cube:interp=tetrahedral[lut_full]');
      chains.push(`[lut_orig][lut_full]blend=all_expr='A*(1-${alpha})+B*${alpha}'[lut_out]`);
      current = 'lut_out';
    }
  } else {
    prepSteps.push(`scale=in_color_matrix=${inMatrix}:in_range=${inRange}:out_color_matrix=bt709:out_range=tv`);
    chains.push(`[0:v:0]${prepSteps.join(',')}[${current}]`);
  }

  const yuvPost: string[] = [];
  if (applyLut) {
    yuvPost.push('scale=out_color_matrix=bt709:out_range=tv');
  }
  yuvPost.push('format=yuv420p');

  if (Math.abs(params.contrast - 1) > 0.001 || Math.abs(params.saturation - 1) > 0.001) {
    requiredFilters.push('eq');
    yuvPost.push(`eq=contrast=${roundSeconds(params.contrast, 3)}:saturation=${roundSeconds(params.saturation, 3)}`);
  }
  if (params.vignette > 0) {
    requiredFilters.push('vignette');
    // Apply vignette in YUV right before luma grain dithering so 16-bit RGB stays unquantized during LUT+blend.
    const angle = roundSeconds(0.12 + params.vignette * 0.66, 4);
    yuvPost.push(`vignette=angle=${angle}:mode=forward`);
  }
  if (params.grain > 0) {
    requiredFilters.push('noise');
    // Luma-only temporal grain applied after vignette breaks 8-bit banding without RGB chroma confetti.
    yuvPost.push(`noise=c0s=${roundSeconds(params.grain, 2)}:c0f=t+u:c1s=0:c2s=0`);
  }

  chains.push(`[${current}]${yuvPost.join(',')}[vout]`);

  return {
    filterComplex: chains.join(';'),
    outputPad: '[vout]',
    requiredFilters: [...new Set(requiredFilters)],
  };
}

interface InputStreamDetails {
  width: number;
  height: number;
  inColorMatrix: 'bt709' | 'bt601';
  inRange: 'tv' | 'pc';
  isHdr: boolean;
  audioCodecs: string[];
}

async function probeGradeInput(ffprobePath: string, execFn: ExecFn, inputPath: string): Promise<InputStreamDetails> {
  const res = await execFn(ffprobePath, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_streams',
    inputPath,
  ]);
  if (res.exitCode !== 0) {
    return { width: 0, height: 0, inColorMatrix: 'bt709', inRange: 'tv', isHdr: false, audioCodecs: [] };
  }
  try {
    const parsed = JSON.parse(res.stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        color_range?: string;
        color_space?: string;
        color_transfer?: string;
      }>;
    };
    const video = parsed.streams?.find((s) => s.codec_type === 'video');
    const audioCodecs = (parsed.streams ?? [])
      .filter((s) => s.codec_type === 'audio')
      .map((s) => s.codec_name?.toLowerCase() ?? 'unknown');
    const colorSpace = (video?.color_space ?? '').toLowerCase();
    const colorTransfer = (video?.color_transfer ?? '').toLowerCase();
    const colorRange = (video?.color_range ?? '').toLowerCase();
    const isHdr =
      colorTransfer === 'smpte2084' ||
      colorTransfer === 'arib-std-b67' ||
      colorSpace.startsWith('bt2020');
    const inColorMatrix: 'bt709' | 'bt601' =
      colorSpace === 'smpte170m' || colorSpace === 'bt470bg' ? 'bt601' : 'bt709';
    const inRange: 'tv' | 'pc' = colorRange === 'pc' || colorRange === 'jpeg' ? 'pc' : 'tv';
    return {
      width: video?.width ?? 0,
      height: video?.height ?? 0,
      inColorMatrix,
      inRange,
      isHdr,
      audioCodecs,
    };
  } catch {
    return { width: 0, height: 0, inColorMatrix: 'bt709', inRange: 'tv', isHdr: false, audioCodecs: [] };
  }
}

async function isSameTargetFile(inputPath: string, outPath: string): Promise<boolean> {
  if (path.resolve(inputPath) === path.resolve(outPath)) return true;
  try {
    const [inReal, outReal] = await Promise.all([realpath(inputPath), realpath(outPath)]);
    if (inReal === outReal) return true;
    const [inStat, outStat] = await Promise.all([stat(inReal), stat(outReal)]);
    return inStat.dev !== 0 && inStat.dev === outStat.dev && inStat.ino === outStat.ino;
  } catch {
    return false;
  }
}

/** Applies a deterministic `.cube` 3D LUT, contrast/saturation, vignette and luma grain pass via FFmpeg. */
export async function gradeVideo(
  input: string,
  options: GradeOptions,
  overrides: Partial<GradeDeps> = {},
): Promise<GradeResult> {
  const deps: GradeDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const inputPath = path.resolve(deps.cwd, input);
  await assertLocalVideoInput(input, inputPath);

  const outPath = path.resolve(deps.cwd, options.out);
  if (!isWithin(deps.cwd, outPath) || outPath === path.resolve(deps.cwd)) {
    throw new BayaanError(`--out must be a file path inside the project directory (${deps.cwd}); got ${options.out}.`);
  }
  await assertNoSymlinkWithin(deps.cwd, outPath, 'write');
  const existingOutStat = await stat(outPath).catch(() => null);
  if (existingOutStat?.isDirectory()) {
    throw new BayaanError(`--out must be a file path, not an existing directory: ${options.out}`);
  }
  if (await isSameTargetFile(inputPath, outPath)) {
    throw new BayaanError('--out must be a different path from <input> so the source file is never overwritten in place.');
  }

  const intensity = parseBoundedNumber('intensity', options.intensity, 1, 0, 1);
  const grain = parseBoundedNumber('grain', options.grain, 0, 0, 30);
  const vignette = parseBoundedNumber('vignette', options.vignette, 0, 0, 1);
  const contrast = parseBoundedNumber('contrast', options.contrast, 1, 0.5, 2);
  const saturation = parseBoundedNumber('saturation', options.saturation, 1, 0, 2);
  const crfRaw = parseBoundedNumber('crf', options.crf, 18, 0, 51);
  if (!Number.isInteger(crfRaw)) throw new BayaanError(`--crf must be an integer between 0 and 51 (got ${options.crf}).`);
  const crf = crfRaw;

  const hasLut = options.lut !== undefined;
  const hasAnyGrade =
    (hasLut && intensity > 0) ||
    grain > 0 ||
    vignette > 0 ||
    Math.abs(contrast - 1) > 0.001 ||
    Math.abs(saturation - 1) > 0.001;
  if (!hasAnyGrade) {
    throw new BayaanError('Specify at least one grading option: --lut, --grain, --vignette, --contrast, or --saturation.');
  }

  let validatedLut: ValidatedCubeLut | null = null;
  let lutDisplay: string | null = null;
  if (options.lut !== undefined) {
    const lutPath = path.resolve(deps.cwd, options.lut);
    if (path.extname(lutPath).toLowerCase() !== '.cube') {
      throw new BayaanError(`LUT file must have a .cube extension: ${options.lut}`);
    }
    if (isWithin(deps.cwd, lutPath)) {
      await assertNoSymlinkWithin(deps.cwd, lutPath, 'read');
    }
    let lutStat;
    try {
      lutStat = await stat(lutPath);
    } catch (error) {
      throw new BayaanError(`Cannot read LUT file ${options.lut}: ${(error as Error).message}`, undefined, { cause: error });
    }
    if (!lutStat.isFile()) {
      throw new BayaanError(`LUT path must be a regular file: ${options.lut}`);
    }
    if (lutStat.size > MAX_LUT_BYTES) {
      throw new BayaanError(`LUT file ${options.lut} exceeds the 64 MiB limit.`);
    }
    const rawLut = await readFile(lutPath, 'utf8');
    validatedLut = validateCubeLut(rawLut, options.lut);
    lutDisplay = displayPath(lutPath, deps.cwd);
  }

  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const details = await probeGradeInput(ffprobe.path, deps.exec, inputPath);
  const padEven = (details.width > 0 && details.width % 2 !== 0) || (details.height > 0 && details.height % 2 !== 0);
  const graph = buildGradeFilterGraph({
    hasLut,
    intensity,
    grain,
    vignette,
    contrast,
    saturation,
    padEven,
    inColorMatrix: details.inColorMatrix,
    inRange: details.inRange,
  });

  const available = await listFilters(ffmpeg.path, deps.exec);
  const missing = graph.requiredFilters.filter((name) => !available.has(name));
  if (missing.length > 0) {
    const hint = ffmpeg.source === 'bundled'
      ? ' Install a current system ffmpeg on PATH or set BAYAAN_FFMPEG.'
      : '';
    throw new MissingDependencyError(`ffmpeg (${ffmpeg.version}) lacks required grading filter(s): ${missing.join(', ')}.${hint}`);
  }

  const warnings: string[] = [];
  if (hasLut && intensity > 0 && ffmpeg.source === 'bundled') {
    warnings.push(`Grading LUT with bundled ffmpeg (${ffmpeg.version}); prefer a modern system ffmpeg for full .cube compatibility.`);
  }
  if (details.isHdr) {
    warnings.push('Input appears to be HDR/BT.2020; output is tagged BT.709 SDR — verify tone-mapping or supply an HDR-to-SDR LUT.');
  }
  if (padEven) {
    warnings.push(`Padded odd input dimensions (${details.width}x${details.height}) by 1px for yuv420p compatibility.`);
  }

  const audioArgs: string[] = [];
  if (details.audioCodecs.length > 0) {
    const outExt = path.extname(outPath).toLowerCase();
    const isMp4Out = outExt === '.mp4' || outExt === '.m4v';
    const incompatible = details.audioCodecs.filter((codec) => !MP4_COPY_AUDIO_CODECS.has(codec));
    if (isMp4Out && incompatible.length > 0) {
      audioArgs.push('-c:a', 'aac', '-b:a', '192k');
      warnings.push(
        `Transcoded ${[...new Set(incompatible)].join(', ')} audio stream(s) to AAC for MP4 container compatibility.`,
      );
    } else {
      audioArgs.push('-c:a', 'copy');
    }
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), 'bayaan-grade-'));
  const stagedOut = path.join(path.dirname(outPath), `.bayaan-grade-${process.pid}-${Date.now()}${path.extname(outPath) || '.mp4'}`);
  try {
    if (validatedLut && intensity > 0) {
      await writeFile(path.join(tempDir, 'grade.cube'), validatedLut.normalized, 'utf8');
    }
    await mkdir(path.dirname(outPath), { recursive: true });
    const args = [
      '-i', inputPath,
      '-filter_complex', graph.filterComplex,
      '-map', graph.outputPad,
      '-map', '0:a?',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', String(crf),
      '-pix_fmt', 'yuv420p',
      '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=off',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv',
      ...audioArgs,
      '-movflags', '+faststart',
      stagedOut,
    ];
    await runFfmpeg(tools, args, 'grading video', { cwd: tempDir });
    await rename(stagedOut, outPath);
    const info = await probeMedia(tools, outPath);
    return gradeResultSchema.parse({
      ok: true,
      input: displayPath(inputPath, deps.cwd),
      out: displayPath(outPath, deps.cwd),
      lut: lutDisplay,
      intensity,
      grain,
      vignette,
      contrast,
      saturation,
      crf,
      duration: info.duration,
      width: info.width,
      height: info.height,
      warnings,
    });
  } catch (error) {
    await rm(stagedOut, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runGrade(
  input: string,
  options: GradeOptions,
  output: Output,
  overrides: Partial<GradeDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await gradeVideo(input, options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  const parts = [
    result.lut ? `LUT ${result.lut} (${Math.round(result.intensity * 100)}%)` : null,
    result.grain > 0 ? `grain ${result.grain}` : null,
    result.vignette > 0 ? `vignette ${result.vignette}` : null,
    Math.abs(result.contrast - 1) > 0.001 ? `contrast ${result.contrast}` : null,
    Math.abs(result.saturation - 1) > 0.001 ? `saturation ${result.saturation}` : null,
  ].filter(Boolean);
  output.info(`Graded ${result.input} → ${result.out} (${parts.join(' · ')})`);
  for (const warning of result.warnings) output.info(`  warn   ${warning}`);
  return ExitCode.Ok;
}

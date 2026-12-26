import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, MissingDependencyError, type ExitCodeValue } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import {
  RVM_ONNX_PYTHON_SCRIPT,
  buildMatteCommandArgv,
  detectMattingCapabilities,
  recommendedRvmDownsample,
  type MattingDetectDeps,
} from '../matting/rvm.js';
import { probeMedia } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export type CutoutBackend = 'auto' | 'chroma' | 'luma' | 'rvm' | 'custom';
export type ResolvedCutoutBackend = 'chroma' | 'luma' | 'rvm' | 'custom';
export type DespillMode = 'none' | 'green' | 'blue';

export interface CutoutOptions {
  out: string;
  backend?: string;
  keyColor?: string;
  similarity?: string;
  blend?: string;
  lumaThreshold?: string;
  lumaTolerance?: string;
  feather?: string;
  invert?: boolean;
  fgOut?: string;
  despill?: string;
  downsample?: string;
  crf?: string;
  from?: string;
  to?: string;
  project?: string;
}

export interface CutoutDeps {
  cwd: string;
  exec: ExecFn;
  env: Record<string, string | undefined>;
  resolve: Partial<ResolveDeps>;
  mattingDetect: Partial<MattingDetectDeps>;
}

export const cutoutSafeZoneSchema = z.enum(['top', 'left', 'right', 'bottom']);
export type CutoutSafeZone = z.infer<typeof cutoutSafeZoneSchema>;

export const cutoutSubjectBboxSchema = z.object({
  /** Normalized [0..1] left edge of foreground subject. */
  x: z.number().min(0).max(1),
  /** Normalized [0..1] top edge (head/crown) of foreground subject. */
  y: z.number().min(0).max(1),
  /** Normalized [0..1] width of foreground subject. */
  width: z.number().min(0).max(1),
  /** Normalized [0..1] height of foreground subject. */
  height: z.number().min(0).max(1),
  /** Fraction [0..1] of frame pixels classified as foreground (luma >= 128). */
  coverage: z.number().min(0).max(1),
  /** Alias for `y` — normalized top edge of subject head/crown. */
  headTopY: z.number().min(0).max(1),
  /** Recommended output pixel Y for behind-subject 2D/overlay typography. */
  suggestedTextY: z.number().int().min(0),
  /** Recommended `--y-offset` for `bayaan vfx render --preset title-3d` behind-subject placement. */
  suggestedBlenderYOffset: z.number().min(-2).max(2),
  /** Normalized [0..1] horizontal center of the foreground subject. */
  centerX: z.number().min(0).max(1).optional(),
  /** Recommended `--scale` in [0.75, 1.35] for `bayaan vfx render --preset title-3d`. */
  suggestedScale: z.number().min(0.75).max(1.35).optional(),
  /** Recommended `--tracking` in [1.0, 1.6] for `bayaan vfx render --preset title-3d`. */
  suggestedTracking: z.number().min(1).max(1.6).optional(),
  /** Clearest open quadrant around the subject for non-occluded HUD/titles. */
  safeZone: cutoutSafeZoneSchema.optional(),
});

export type CutoutSubjectBbox = z.infer<typeof cutoutSubjectBboxSchema>;

export const cutoutResultSchema = z.object({
  ok: z.literal(true),
  backend: z.enum(['chroma', 'luma', 'rvm', 'custom']),
  input: z.string(),
  out: z.string(),
  fgOut: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  duration: z.number(),
  range: z.literal('full'),
  subjectBbox: cutoutSubjectBboxSchema.nullable().optional(),
  warnings: z.array(z.string()),
});

export type CutoutResult = z.infer<typeof cutoutResultSchema>;

function buildSubjectBbox(
  rawX: number,
  rawY: number,
  rawWidth: number,
  rawHeight: number,
  rawCoverage: number,
  outputHeight: number,
): CutoutSubjectBbox {
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  const x = r4(clamp01(rawX));
  const y = r4(clamp01(rawY));
  const width = r4(clamp01(Math.min(rawWidth, 1 - x)));
  const height = r4(clamp01(Math.min(rawHeight, 1 - y)));
  const coverage = r4(clamp01(rawCoverage));
  const headTopY = y;
  const targetNormY = Math.max(0.08, Math.min(0.42, y + height * 0.16));
  const suggestedTextY = Math.max(0, Math.round(outputHeight * targetNormY));
  const suggestedBlenderYOffset = r2(Math.max(-1.5, Math.min(1.5, (0.5 - targetNormY) * 1.8)));

  const centerX = r4(clamp01(x + width / 2));

  // Scale down gently for wide/close-up subjects or low headroom (headTopY < 0.15) so center letters aren't swallowed.
  let rawScale = 1.18 - width * 0.55;
  if (headTopY < 0.15) {
    rawScale -= (0.15 - headTopY) * 1.2;
  } else if (headTopY >= 0.3 && width < 0.35) {
    rawScale += 0.08;
  }
  const suggestedScale = r2(Math.max(0.75, Math.min(1.35, rawScale)));

  // Widen letter tracking when a centered subject occupies the middle horizontal third (0.4..0.6).
  const occupiesMiddleThird = x < 0.4 && x + width > 0.6;
  const rawTracking = occupiesMiddleThird
    ? 1.15 + Math.min(0.45, width * 0.65 + (headTopY < 0.2 ? 0.08 : 0))
    : 1.0;
  const suggestedTracking = r2(Math.max(1.0, Math.min(1.6, rawTracking)));

  let safeZone: CutoutSafeZone;
  if (headTopY >= 0.25) {
    safeZone = 'top';
  } else if (centerX > 0.55) {
    safeZone = 'left';
  } else if (centerX < 0.45) {
    safeZone = 'right';
  } else {
    safeZone = 'bottom';
  }

  return {
    x,
    y,
    width,
    height,
    coverage,
    headTopY,
    suggestedTextY,
    suggestedBlenderYOffset,
    centerX,
    suggestedScale,
    suggestedTracking,
    safeZone,
  };
}

function medianValue(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Picks 3 representative matte sample timestamps (25%, 50%, 75%) or 1 frame for short clips (< 0.3s). */
export function selectSubjectBboxTimestamps(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0.1) return [0];
  if (duration < 0.3) return [roundSeconds(duration * 0.5, 3)];
  return [
    roundSeconds(duration * 0.25, 3),
    roundSeconds(duration * 0.5, 3),
    roundSeconds(duration * 0.75, 3),
  ];
}

/** Aggregates multi-frame subject bounding boxes via per-edge median so single outlier frames don't misframe subjects. */
export function aggregateSubjectBboxes(
  samples: readonly CutoutSubjectBbox[],
  outputHeight: number,
): CutoutSubjectBbox | null {
  if (samples.length === 0) return null;
  if (samples.length === 1) {
    const s = samples[0]!;
    return buildSubjectBbox(s.x, s.y, s.width, s.height, s.coverage, outputHeight);
  }
  const left = medianValue(samples.map((s) => s.x));
  const right = medianValue(samples.map((s) => s.x + s.width));
  const top = medianValue(samples.map((s) => s.y));
  const bottom = medianValue(samples.map((s) => s.y + s.height));
  const coverage = medianValue(samples.map((s) => s.coverage));
  return buildSubjectBbox(
    left,
    top,
    Math.max(0, right - left),
    Math.max(0, bottom - top),
    coverage,
    outputHeight,
  );
}

/** Computes normalized foreground subject bounds and behind-subject typography hints from a grayscale matte frame. */
export function computeSubjectBboxFromGrayFrame(
  bytes: Uint8Array,
  sampleWidth: number,
  sampleHeight: number,
  outputHeight: number,
  threshold = 128,
): CutoutSubjectBbox | null {
  const total = sampleWidth * sampleHeight;
  if (total <= 0 || bytes.length < total) return null;
  let minX = sampleWidth;
  let minY = sampleHeight;
  let maxX = -1;
  let maxY = -1;
  let fgCount = 0;

  for (let py = 0; py < sampleHeight; py++) {
    const rowOff = py * sampleWidth;
    for (let px = 0; px < sampleWidth; px++) {
      if (bytes[rowOff + px]! >= threshold) {
        fgCount++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (fgCount === 0 || maxX < minX || maxY < minY) return null;

  return buildSubjectBbox(
    minX / sampleWidth,
    minY / sampleHeight,
    (maxX - minX + 1) / sampleWidth,
    (maxY - minY + 1) / sampleHeight,
    fgCount / total,
    outputHeight,
  );
}

const COLOR_PRESETS: Record<string, string> = {
  green: '0x00FF00',
  greenscreen: '0x00FF00',
  blue: '0x0000FF',
  bluescreen: '0x0000FF',
};

/** Normalizes a key color preset (`green`, `blue`) or hex (`#00FF00`, `0x00FF00`, `00FF00`) to `0xRRGGBB`. */
export function normalizeKeyColor(raw: string): string {
  const trimmed = raw.trim();
  const preset = COLOR_PRESETS[trimmed.toLowerCase()];
  if (preset) return preset;
  const match = /^(?:#|0x)?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (!match?.[1]) {
    throw new BayaanError(
      `--key-color must be a 6-digit hex color (e.g. 0x00FF00 or #00FF00) or preset ("green", "blue"); got "${raw}".`,
    );
  }
  return `0x${match[1].toUpperCase()}`;
}

function parseBackend(raw: string | undefined): CutoutBackend {
  const normalized = (raw ?? 'auto').trim().toLowerCase();
  if (
    normalized !== 'auto' &&
    normalized !== 'chroma' &&
    normalized !== 'luma' &&
    normalized !== 'rvm' &&
    normalized !== 'custom'
  ) {
    throw new BayaanError(`--backend must be auto, chroma, luma, rvm, or custom (got "${raw}").`);
  }
  return normalized;
}

function parseDespill(raw: string | undefined): DespillMode {
  const normalized = (raw ?? 'none').trim().toLowerCase();
  if (normalized !== 'none' && normalized !== 'green' && normalized !== 'blue') {
    throw new BayaanError(`--despill must be none, green, or blue (got "${raw}").`);
  }
  return normalized;
}

function parseBoundedNumber(
  raw: string | undefined,
  flag: string,
  defaultValue: number,
  min: number,
  max: number,
  options: { exclusiveMin?: boolean } = {},
): number {
  if (raw === undefined) return defaultValue;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError(`${flag} must be a number between ${min} and ${max} (got empty value).`);
  const val = Number(trimmed);
  const below = options.exclusiveMin ? val <= min : val < min;
  if (!Number.isFinite(val) || below || val > max) {
    throw new BayaanError(`${flag} must be a number ${options.exclusiveMin ? '>' : '>='} ${min} and <= ${max} (got ${raw}).`);
  }
  return val;
}

function parseOptionalTime(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError(`${flag} must be a non-negative number of seconds (got empty value).`);
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0) {
    throw new BayaanError(`${flag} must be a non-negative number of seconds (got ${raw}).`);
  }
  return val;
}

function parseCrf(raw: string | undefined): number {
  if (raw === undefined) return 14;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError('--crf must be an integer between 0 and 51 (got empty value).');
  const val = Number(trimmed);
  if (!Number.isInteger(val) || val < 0 || val > 51) {
    throw new BayaanError(`--crf must be an integer between 0 and 51 (got ${raw}).`);
  }
  return val;
}

async function normalizeTargetKey(filePath: string): Promise<string> {
  const abs = path.resolve(filePath);
  const parent = path.dirname(abs);
  const base = path.basename(abs);
  const realParent = await realpath(parent).catch(() => parent);
  const joined = path.join(realParent, base);
  return process.platform === 'win32' || process.platform === 'darwin' ? joined.toLowerCase() : joined;
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  if (path.resolve(a) === path.resolve(b)) return true;
  if ((await normalizeTargetKey(a)) === (await normalizeTargetKey(b))) return true;
  try {
    const [ra, rb] = await Promise.all([realpath(a), realpath(b)]);
    if (ra === rb) return true;
    const [sa, sb] = await Promise.all([stat(ra), stat(rb)]);
    return sa.dev !== 0 && sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

async function usesIntegerLumakey(ffmpegPath: string, exec: ExecFn): Promise<boolean> {
  const res = await exec(ffmpegPath, ['-hide_banner', '-h', 'filter=lumakey']);
  return res.exitCode === 0 && /threshold\s+<int>/.test(res.stdout);
}

async function probeDisplayMeta(
  ffprobePath: string,
  exec: ExecFn,
  filePath: string,
  fallback: { width: number; height: number; fps: number },
): Promise<{ width: number; height: number; fpsRational: string }> {
  const res = await exec(ffprobePath, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate:stream_tags=rotate:stream_side_data=rotation',
    '-print_format', 'json',
    filePath,
  ]);
  if (res.exitCode !== 0) {
    return { width: fallback.width, height: fallback.height, fpsRational: String(fallback.fps) };
  }
  try {
    const parsed = JSON.parse(res.stdout) as {
      streams?: Array<{
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        tags?: { rotate?: string };
        side_data_list?: Array<{ rotation?: number | string }>;
      }>;
    };
    const s = parsed.streams?.[0];
    if (!s) return { width: fallback.width, height: fallback.height, fpsRational: String(fallback.fps) };
    let width = s.width ?? fallback.width;
    let height = s.height ?? fallback.height;
    const rotRaw = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate;
    const rotation = rotRaw !== undefined ? Number(rotRaw) : 0;
    if (Number.isFinite(rotation) && Math.abs(Math.round(rotation)) % 180 === 90) {
      [width, height] = [height, width];
    }
    const validRate = (r: string | undefined) => Boolean(r && /^\d+(?:\/[1-9]\d*)?$/.test(r) && r !== '0/0' && r !== '0/1');
    const fpsRational = validRate(s.avg_frame_rate)
      ? s.avg_frame_rate!
      : validRate(s.r_frame_rate)
        ? s.r_frame_rate!
        : String(fallback.fps);
    return { width, height, fpsRational };
  } catch {
    return { width: fallback.width, height: fallback.height, fpsRational: String(fallback.fps) };
  }
}

/** Builds the FFmpeg `-vf` filter chain for chroma or luma grayscale matte extraction. */
export function buildKeyMatteFilter(options: {
  mode: 'chroma' | 'luma';
  keyColor?: string;
  similarity: number;
  blend: number;
  lumaThreshold: number;
  lumaTolerance: number;
  lumakeyIntScale?: boolean;
  feather: number;
  invert: boolean;
}): string {
  const steps: string[] = [];
  if (options.mode === 'chroma') {
    if (!options.keyColor) {
      throw new BayaanError('Chroma keying requires --key-color (e.g. --key-color green or --key-color 0x00FF00).');
    }
    steps.push('format=rgba', `colorkey=${options.keyColor}:${options.similarity}:${options.blend}`);
  } else {
    // Expand to full-range PC luma so TV-range black (16) maps to 0.0 and white (235) maps to 1.0.
    // Older FFmpeg (<=4.0 bundled build) accepts 8-bit integer 0..255 lumakey options instead of 0..1 floats.
    const scaleVal = (v: number) => (options.lumakeyIntScale ? Math.round(v * 255) : v);
    steps.push(
      'scale=out_range=pc',
      'format=yuva444p',
      `lumakey=threshold=${scaleVal(options.lumaThreshold)}:tolerance=${scaleVal(options.lumaTolerance)}:softness=${scaleVal(options.blend)}`,
    );
  }
  steps.push('alphaextract');
  if (options.feather > 0) {
    steps.push(`gblur=sigma=${options.feather}`);
  }
  if (options.invert) {
    steps.push('negate');
  }
  steps.push('pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black', 'scale=in_range=pc:out_range=pc', 'format=yuvj420p');
  return steps.join(',');
}

function resolveAutoBackend(
  options: { keyColor?: string },
  env: Record<string, string | undefined>,
): ResolvedCutoutBackend {
  if (options.keyColor) return 'chroma';
  if (env.BAYAAN_MATTE_CMD?.trim()) return 'custom';
  if (env.BAYAAN_RVM_MODEL?.trim()) return 'rvm';
  throw new MissingDependencyError(
    'No subject matting backend configured for `--backend auto`.\n' +
      'Choose one of three open-source options:\n' +
      '  1. Neural video matting (Robust Video Matting ONNX): install `pip install onnxruntime numpy`, download `rvm_mobilenetv3_fp32.onnx`, and set `BAYAAN_RVM_MODEL=/path/to/rvm_mobilenetv3_fp32.onnx`.\n' +
      '  2. Custom matting pipeline (SAM 2 / BiRefNet / rembg): set `BAYAAN_MATTE_CMD="your-tool --in {input} --out {output}"`.\n' +
      '  3. Zero-install keying (greenscreen/bluescreen or studio luma): pass `--backend chroma --key-color green` or `--backend luma`.',
  );
}

/**
 * Generates a universal full-range grayscale luma matte MP4 (white=foreground, black=background)
 * from a video clip using Tier 0 keying (`chroma` / `luma`) or Tier 2 neural matting (`rvm` ONNX / `BAYAAN_MATTE_CMD`),
 * and optionally extracts a transparent ProRes 4444 / VP9 foreground cutout (`--fg-out`).
 */
export async function generateCutout(
  input: string,
  options: CutoutOptions,
  overrides: Partial<CutoutDeps> = {},
): Promise<CutoutResult> {
  const env = overrides.env ?? process.env;
  const deps: CutoutDeps = {
    cwd: process.cwd(),
    exec: createExec(),
    env,
    resolve: {},
    mattingDetect: {},
    ...overrides,
  };

  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? deps.cwd}`);
  }

  const inputPath = path.resolve(deps.cwd, input);
  const inputStat = await stat(inputPath).catch(() => null);
  if (!inputStat?.isFile()) {
    throw new BayaanError(`Input video not found: ${input}`);
  }

  const outPath = path.resolve(projectDir, options.out);
  if (!isWithin(projectDir, outPath) || outPath === projectDir) {
    throw new BayaanError(`--out must be a file path inside the project directory (${projectDir}); got ${options.out}.`);
  }
  const outExt = path.extname(outPath).toLowerCase();
  if (outExt !== '.mp4' && outExt !== '.mov') {
    throw new BayaanError(`--out must end with ".mp4" or ".mov" (got ${options.out}).`);
  }
  await assertNoSymlinkWithin(projectDir, outPath, 'write');
  const existingOut = await stat(outPath).catch(() => null);
  if (existingOut?.isDirectory()) {
    throw new BayaanError(`--out must be a file path, not an existing directory: ${options.out}`);
  }
  if (await isSameFile(inputPath, outPath)) {
    throw new BayaanError('--out cannot overwrite the input video.');
  }

  let fgOutPath: string | null = null;
  let fgOutExt = '.mov';
  if (options.fgOut !== undefined) {
    fgOutPath = path.resolve(projectDir, options.fgOut);
    if (!isWithin(projectDir, fgOutPath) || fgOutPath === projectDir) {
      throw new BayaanError(`--fg-out must be a file path inside the project directory (${projectDir}); got ${options.fgOut}.`);
    }
    fgOutExt = path.extname(fgOutPath).toLowerCase();
    if (fgOutExt !== '.mov' && fgOutExt !== '.webm') {
      throw new BayaanError(`--fg-out must end with ".mov" (ProRes 4444 alpha) or ".webm" (VP9 alpha); got ${options.fgOut}.`);
    }
    await assertNoSymlinkWithin(projectDir, fgOutPath, 'write');
    const existingFg = await stat(fgOutPath).catch(() => null);
    if (existingFg?.isDirectory()) {
      throw new BayaanError(`--fg-out must be a file path, not an existing directory: ${options.fgOut}`);
    }
    if (await isSameFile(inputPath, fgOutPath)) {
      throw new BayaanError('--fg-out cannot overwrite the input video.');
    }
    if (await isSameFile(outPath, fgOutPath)) {
      throw new BayaanError('--fg-out must be a different path from --out.');
    }
  }

  const requestedBackend = parseBackend(options.backend);
  const keyColor = options.keyColor !== undefined ? normalizeKeyColor(options.keyColor) : undefined;
  const similarity = parseBoundedNumber(options.similarity, '--similarity', 0.28, 0, 1, { exclusiveMin: true });
  const blend = parseBoundedNumber(options.blend, '--blend', 0.08, 0, 1);
  const lumaThreshold = parseBoundedNumber(options.lumaThreshold, '--luma-threshold', 0.1, 0, 1);
  const lumaTolerance = parseBoundedNumber(options.lumaTolerance, '--luma-tolerance', 0.1, 0, 1, { exclusiveMin: true });
  const feather = parseBoundedNumber(options.feather, '--feather', 0, 0, 20);
  const invert = Boolean(options.invert);
  const despill = parseDespill(options.despill);
  const crf = parseCrf(options.crf);
  const fromS = parseOptionalTime(options.from, '--from');
  const toS = parseOptionalTime(options.to, '--to');
  if (toS !== undefined && toS <= (fromS ?? 0)) {
    throw new BayaanError(`--to (${toS}s) must be strictly greater than --from (${fromS ?? 0}s).`);
  }
  const downsampleOverride =
    options.downsample !== undefined
      ? parseBoundedNumber(options.downsample, '--downsample', 0.25, 0.1, 1)
      : undefined;

  const backend: ResolvedCutoutBackend =
    requestedBackend === 'auto' ? resolveAutoBackend({ keyColor }, deps.env) : requestedBackend;

  if (backend === 'chroma' && !keyColor) {
    throw new BayaanError('`--backend chroma` requires `--key-color` (e.g. `--key-color green` or `--key-color 0x00FF00`).');
  }

  const [ffmpeg, ffprobe] = await Promise.all([
    resolveFfmpeg({ exec: deps.exec, ...deps.resolve }),
    resolveFfprobe({ exec: deps.exec, ...deps.resolve }),
  ]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  // Preflight required FFmpeg filters so missing capabilities exit with code 2 (MissingDependencyError).
  const availableFilters = await listFilters(ffmpeg.path, deps.exec);
  const neededFilters: string[] = [];
  if (backend === 'chroma') neededFilters.push('colorkey', 'alphaextract');
  if (backend === 'luma') neededFilters.push('lumakey', 'alphaextract');
  if (feather > 0) neededFilters.push('gblur');
  if (invert) neededFilters.push('negate');
  if (fgOutPath) {
    neededFilters.push('alphamerge', 'scale2ref');
    if (despill !== 'none') neededFilters.push('despill');
  }
  const missingFilters = [...new Set(neededFilters)].filter((f) => !availableFilters.has(f));
  if (missingFilters.length > 0) {
    throw new MissingDependencyError(
      `FFmpeg at "${ffmpeg.path}" lacks filter(s) required for cutout: ${missingFilters.join(', ')}. Install a full FFmpeg build or set BAYAAN_FFMPEG.`,
    );
  }

  const sourceInfo = await probeMedia(tools, inputPath);
  const displayMeta = await probeDisplayMeta(ffprobe.path, deps.exec, inputPath, {
    width: sourceInfo.width,
    height: sourceInfo.height,
    fps: sourceInfo.fps,
  });

  const effectiveFrom = fromS ?? 0;
  if (effectiveFrom >= sourceInfo.duration) {
    throw new BayaanError(`--from (${effectiveFrom}s) is at or beyond input video duration (${sourceInfo.duration}s).`);
  }
  const effectiveDuration =
    toS !== undefined
      ? Math.max(0.05, Math.min(toS, sourceInfo.duration) - effectiveFrom)
      : fromS !== undefined
        ? Math.max(0.05, sourceInfo.duration - effectiveFrom)
        : undefined;

  const trimArgs: string[] = [];
  if (fromS !== undefined) trimArgs.push('-ss', String(fromS));
  if (effectiveDuration !== undefined) trimArgs.push('-t', String(roundSeconds(effectiveDuration, 4)));

  const warnings: string[] = [];
  if (despill !== 'none' && !fgOutPath) {
    warnings.push('--despill only affects --fg-out (matte MP4 output is grayscale); pass --fg-out <fg.mov> to apply despill.');
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  if (fgOutPath) await mkdir(path.dirname(fgOutPath), { recursive: true });

  const nonce = randomBytes(6).toString('hex');
  const stagedOut = path.join(path.dirname(outPath), `.bayaan-cutout-${process.pid}-${nonce}${outExt}`);
  const stagedFg = fgOutPath
    ? path.join(path.dirname(fgOutPath), `.bayaan-cutout-fg-${process.pid}-${nonce}${fgOutExt}`)
    : null;

  const tempDir = await mkdtemp(path.join(tmpdir(), 'bayaan-cutout-'));

  try {
    if (backend === 'chroma' || backend === 'luma') {
      const lumakeyIntScale = backend === 'luma' ? await usesIntegerLumakey(ffmpeg.path, deps.exec) : false;
      const vf = buildKeyMatteFilter({
        mode: backend,
        keyColor,
        similarity,
        blend,
        lumaThreshold,
        lumaTolerance,
        lumakeyIntScale,
        feather,
        invert,
      });
      await runFfmpeg(
        tools,
        [
          ...trimArgs,
          '-i',
          inputPath,
          '-vf',
          vf,
          '-c:v',
          'libx264',
          '-preset',
          'medium',
          '-crf',
          String(crf),
          '-color_range',
          'pc',
          '-x264-params',
          'fullrange=on',
          '-an',
          '-movflags',
          '+faststart',
          stagedOut,
        ],
        `extracting ${backend} grayscale matte`,
      );
    } else if (backend === 'rvm') {
      const caps = await detectMattingCapabilities({
        env: deps.env,
        exec: deps.exec,
        timeoutMs: 15000,
        ...deps.mattingDetect,
      });
      if (!caps.rvmModelPath || !caps.rvmModelFound) {
        throw new MissingDependencyError(
          caps.rvmModelPath
            ? `BAYAAN_RVM_MODEL="${caps.rvmModelPath}" does not exist or is not a .onnx file.`
            : 'RVM ONNX backend requires BAYAAN_RVM_MODEL pointing to an Apache-2.0 Robust Video Matting .onnx file (e.g. rvm_mobilenetv3_fp32.onnx).',
        );
      }
      if (!caps.pythonPath) {
        throw new MissingDependencyError(
          'RVM ONNX backend requires Python 3 on PATH (or set BAYAAN_PYTHON). Install `pip install onnxruntime numpy`.',
        );
      }
      if (!caps.onnxRuntimeReady) {
        throw new MissingDependencyError(
          `Python at "${caps.pythonPath}" could not import onnxruntime and numpy. Run \`${caps.pythonPath} -m pip install onnxruntime numpy\`.`,
        );
      }

      const scriptPath = path.join(tempDir, 'rvm_onnx.py');
      await writeFile(scriptPath, RVM_ONNX_PYTHON_SCRIPT, 'utf8');
      const downsample = downsampleOverride ?? recommendedRvmDownsample(displayMeta.width, displayMeta.height);
      const pyArgs = [
        scriptPath,
        '--ffmpeg',
        ffmpeg.path,
        '--model',
        caps.rvmModelPath,
        '--input',
        inputPath,
        '--output',
        stagedOut,
        '--width',
        String(displayMeta.width),
        '--height',
        String(displayMeta.height),
        '--fps',
        displayMeta.fpsRational,
        '--downsample',
        String(downsample),
        '--crf',
        String(crf),
      ];
      if (fromS !== undefined) pyArgs.push('--from-s', String(fromS));
      if (effectiveDuration !== undefined) pyArgs.push('--duration-s', String(roundSeconds(effectiveDuration, 4)));
      if (feather > 0) pyArgs.push('--feather', String(feather));
      if (invert) pyArgs.push('--invert');

      const res = await deps.exec(caps.pythonPath, pyArgs, { env: deps.env });
      if (res.exitCode !== 0) {
        throw new BayaanError(
          `RVM ONNX matting failed (exit ${res.exitCode}):\n${res.stderr.trim() || res.stdout.trim()}`,
        );
      }
    } else {
      // Custom backend via BAYAAN_MATTE_CMD
      const template = deps.env.BAYAAN_MATTE_CMD?.trim();
      if (!template) {
        throw new MissingDependencyError(
          '`--backend custom` requires `BAYAAN_MATTE_CMD` to be set (e.g. `BAYAAN_MATTE_CMD="python3 matte.py --in {input} --out {output}"`).',
        );
      }
      let customInput = inputPath;
      if (trimArgs.length > 0) {
        // Slice input so --from/--to works identically with any external matting binary.
        customInput = path.join(tempDir, 'trimmed-input.mp4');
        await runFfmpeg(
          tools,
          [
            ...trimArgs,
            '-i',
            inputPath,
            '-vf',
            'pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '12',
            '-pix_fmt',
            'yuv420p',
            '-an',
            customInput,
          ],
          'trimming input for BAYAAN_MATTE_CMD',
        );
      }
      const rawCustomOut = path.join(tempDir, 'raw-matte.mp4');
      const { command, args } = buildMatteCommandArgv(template, {
        input: customInput,
        output: rawCustomOut,
        width: displayMeta.width,
        height: displayMeta.height,
        fps: displayMeta.fpsRational,
      });
      const res = await deps.exec(command, args, { env: deps.env });
      if (res.exitCode !== 0) {
        throw new BayaanError(
          `BAYAAN_MATTE_CMD failed (exit ${res.exitCode}):\n${res.stderr.trim() || res.stdout.trim()}`,
        );
      }
      const rawStat = await stat(rawCustomOut).catch(() => null);
      if (!rawStat?.isFile() || rawStat.size === 0) {
        throw new BayaanError('BAYAAN_MATTE_CMD exited 0 but did not produce a non-empty output file at {output}.');
      }
      // Verify external command produced a decodable video stream before normalizing.
      await probeMedia(tools, rawCustomOut).catch((err: unknown) => {
        throw new BayaanError(
          `BAYAAN_MATTE_CMD produced an unreadable or non-video file at {output}: ${(err as Error).message}`,
        );
      });
      // Normalize external matte output to full-range grayscale H.264 MP4 (applying --feather / --invert if requested).
      const postSteps = ['scale=out_range=pc,format=gray'];
      if (feather > 0) postSteps.push(`gblur=sigma=${feather}`);
      if (invert) postSteps.push('negate');
      postSteps.push('pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black', 'scale=in_range=pc:out_range=pc', 'format=yuvj420p');
      await runFfmpeg(
        tools,
        [
          '-i',
          rawCustomOut,
          '-vf',
          postSteps.join(','),
          '-c:v',
          'libx264',
          '-preset',
          'medium',
          '-crf',
          String(crf),
          '-color_range',
          'pc',
          '-x264-params',
          'fullrange=on',
          '-an',
          '-movflags',
          '+faststart',
          stagedOut,
        ],
        'normalizing custom matte to full-range grayscale MP4',
      );
    }

    const matteInfo = await probeMedia(tools, stagedOut);

    // Best-effort multi-frame subject bounding-box telemetry (25%, 50%, 75% timestamps; 1 frame for < 0.3s clips).
    let subjectBbox: CutoutSubjectBbox | null = null;
    try {
      const sampleW = 160;
      const sampleH = 90;
      const timestamps = selectSubjectBboxTimestamps(matteInfo.duration);
      const frameSamples = await Promise.all(
        timestamps.map(async (ts, idx): Promise<CutoutSubjectBbox | null> => {
          const samplePath = path.join(tempDir, `matte-sample-${idx}.gray`);
          const sampleArgs = [
            ...(ts > 0 ? ['-ss', String(ts)] : []),
            '-i',
            stagedOut,
            '-frames:v',
            '1',
            '-vf',
            `scale=${sampleW}:${sampleH}:flags=area,scale=out_range=pc,format=gray`,
            '-f',
            'rawvideo',
            samplePath,
          ];
          const sampleRes = await deps.exec(tools.ffmpeg, ['-v', 'error', '-nostdin', '-y', ...sampleArgs]);
          if (sampleRes.exitCode !== 0) return null;
          const buf = await readFile(samplePath).catch(() => null);
          if (!buf || buf.length < sampleW * sampleH) return null;
          return computeSubjectBboxFromGrayFrame(buf, sampleW, sampleH, matteInfo.height);
        }),
      );
      const validSamples = frameSamples.filter((s): s is CutoutSubjectBbox => s !== null);
      subjectBbox = aggregateSubjectBboxes(validSamples, matteInfo.height);
    } catch {
      subjectBbox = null;
    }

    if (fgOutPath && stagedFg) {
      const despillStep = despill !== 'none' ? `,despill=${despill}` : '';
      const evenPad = fgOutExt === '.webm' ? ',pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:0x00000000' : '';
      const fgFilter =
        `[0:v:0]fps=${displayMeta.fpsRational},scale=in_color_matrix=bt709:out_color_matrix=bt709,format=rgba${despillStep}${evenPad},settb=AVTB,setpts=PTS-STARTPTS[fg_pre];` +
        `[1:v:0]fps=${displayMeta.fpsRational},settb=AVTB,setpts=PTS-STARTPTS[m_pre];` +
        '[m_pre][fg_pre]scale2ref=w=iw:h=ih[m_s][fg_s];' +
        '[m_s]scale=out_range=pc,format=gray[m];' +
        '[fg_s][m]alphamerge[out]';
      const codecArgs =
        fgOutExt === '.webm'
          ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', String(crf), '-b:v', '0', '-auto-alt-ref', '0']
          : ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16'];
      await runFfmpeg(
        tools,
        [
          ...trimArgs,
          '-i',
          inputPath,
          '-i',
          stagedOut,
          '-filter_complex',
          fgFilter,
          '-map',
          '[out]',
          '-shortest',
          ...codecArgs,
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-an',
          stagedFg,
        ],
        'extracting alpha foreground cutout',
      );
    }

    await rename(stagedOut, outPath);
    if (fgOutPath && stagedFg) {
      await rename(stagedFg, fgOutPath);
    }

    return cutoutResultSchema.parse({
      ok: true,
      backend,
      input: displayPath(inputPath, deps.cwd),
      out: displayPath(outPath, deps.cwd),
      fgOut: fgOutPath ? displayPath(fgOutPath, deps.cwd) : null,
      width: matteInfo.width,
      height: matteInfo.height,
      fps: matteInfo.fps,
      duration: matteInfo.duration,
      range: 'full',
      subjectBbox,
      warnings,
    });
  } catch (error) {
    await rm(stagedOut, { force: true }).catch(() => undefined);
    if (stagedFg) await rm(stagedFg, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runCutout(
  input: string,
  options: CutoutOptions,
  output: Output,
  overrides: Partial<CutoutDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const loggedExec: ExecFn = (file, args, opts) =>
    baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const result = await generateCutout(input, options, { ...overrides, exec: loggedExec });
  output.result(result);
  const fgPart = result.fgOut ? ` + foreground ${result.fgOut}` : '';
  output.info(
    `Cutout matte via ${result.backend} → ${result.out}${fgPart} (${result.width}x${result.height} @ ${result.fps} fps, ${result.duration}s)`,
  );
  for (const warning of result.warnings) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

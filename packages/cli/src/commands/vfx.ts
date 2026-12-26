import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { parseAudioTimeline } from '../audio/timeline.js';
import { detectBlender, engineStatusSchema, type EngineDetectDeps } from '../engines/detect.js';
import { BayaanError, ExitCode, MissingDependencyError, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { probeMedia } from '../media/probe.js';
import { escapeImagePattern, runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import {
  BLENDER_VFX_DRIVER_SCRIPT,
  VFX_DEVICE_FRAMINGS,
  VFX_DEVICE_LIGHTINGS,
  VFX_PRESETS,
  VFX_PRESET_IDS,
  VFX_RENDER_ENGINES,
  VFX_TITLE_MATERIALS,
  buildBlenderArgs,
  parseBlenderMajorVersion,
  parseHexToLinearRgb,
  vfxJobConfigSchema,
  vfxPresetInfoSchema,
  type VfxPresetId,
} from '../vfx/blender.js';
import { displayPath } from '../workspace.js';

export interface VfxRenderOptions {
  out: string;
  preset?: string;
  blend?: string;
  script?: string;
  transparent?: boolean;
  width?: string;
  height?: string;
  fps?: string;
  duration?: string;
  sceneId?: string;
  fromFrame?: string;
  toFrame?: string;
  engine?: string;
  renderEngine?: string;
  samples?: string;
  device?: string;
  look?: string;
  draft?: boolean;
  cache?: boolean;
  text?: string;
  font?: string;
  material?: string;
  tracking?: string;
  scale?: string;
  yOffset?: string;
  framing?: string;
  lighting?: string;
  accent?: string;
  bg?: string;
  texture?: string;
  input?: string;
  exposure?: string;
  bloom?: string;
  dispersion?: string;
  vignette?: string;
  crf?: string;
  timeout?: string;
  project?: string;
}

export interface VfxDeps {
  cwd: string;
  exec: ExecFn;
  env: Record<string, string | undefined>;
  resolve: Partial<ResolveDeps>;
  engineDetect: Partial<EngineDetectDeps>;
}

export const vfxPresetsResultSchema = z.object({
  ok: z.literal(true),
  blender: engineStatusSchema,
  presets: z.array(vfxPresetInfoSchema),
});

export type VfxPresetsResult = z.infer<typeof vfxPresetsResultSchema>;

export const vfxRenderResultSchema = z.object({
  ok: z.literal(true),
  mode: z.enum(['preset', 'blend', 'script']),
  preset: z.enum(VFX_PRESET_IDS).nullable(),
  blenderVersion: z.string().nullable(),
  engine: z.enum(['auto', 'eevee', 'cycles']),
  out: z.string(),
  transparent: z.boolean(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  frames: z.number().int(),
  duration: z.number(),
  hasAudio: z.boolean(),
  cached: z.boolean().default(false),
  warnings: z.array(z.string()),
});

export type VfxRenderResult = z.infer<typeof vfxRenderResultSchema>;

const DEFAULT_BLENDER_TIMEOUT_S = 3600;

function parseIntInRange(raw: string | undefined, flag: string, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError(`${flag} must be an integer between ${min} and ${max} (got empty value).`);
  const val = Number(trimmed);
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new BayaanError(`${flag} must be an integer between ${min} and ${max} (got ${raw}).`);
  }
  return val;
}

function parseEvenInt(raw: string | undefined, flag: string, fallback: number, min: number, max: number): number {
  const val = parseIntInRange(raw, flag, fallback, min, max);
  if (val % 2 !== 0) throw new BayaanError(`${flag} must be an even integer (got ${val}).`);
  return val;
}

function parseFloatInRange(
  raw: string | undefined,
  flag: string,
  fallback: number,
  min: number,
  max: number,
  options: { exclusiveMin?: boolean } = {},
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError(`${flag} must be a number between ${min} and ${max} (got empty value).`);
  const val = Number(trimmed);
  const tooLow = options.exclusiveMin ? val <= min : val < min;
  if (!Number.isFinite(val) || tooLow || val > max) {
    throw new BayaanError(`${flag} must be a number ${options.exclusiveMin ? '>' : '>='} ${min} and <= ${max} (got ${raw}).`);
  }
  return val;
}

function parsePreset(raw: string): VfxPresetId {
  const normalized = raw.trim().toLowerCase();
  if ((VFX_PRESET_IDS as readonly string[]).includes(normalized)) {
    return normalized as VfxPresetId;
  }
  throw new BayaanError(`--preset must be one of ${VFX_PRESET_IDS.join(', ')} (got "${raw}").`);
}

function parseEnum<T extends string>(raw: string | undefined, flag: string, allowed: readonly T[], fallback: T): T {
  const normalized = (raw ?? fallback).trim().toLowerCase();
  if ((allowed as readonly string[]).includes(normalized)) return normalized as T;
  throw new BayaanError(`${flag} must be one of ${allowed.join(', ')} (got "${raw}").`);
}

function parseBlenderTimeoutMs(
  rawFlag: string | undefined,
  env: Record<string, string | undefined>,
): number {
  if (rawFlag !== undefined) {
    return parseIntInRange(rawFlag, '--timeout', DEFAULT_BLENDER_TIMEOUT_S, 10, 86400) * 1000;
  }
  const envRaw = env.BAYAAN_BLENDER_TIMEOUT_MS?.trim();
  if (envRaw) {
    return parseIntInRange(envRaw, 'BAYAAN_BLENDER_TIMEOUT_MS', DEFAULT_BLENDER_TIMEOUT_S * 1000, 10_000, 86_400_000);
  }
  return DEFAULT_BLENDER_TIMEOUT_S * 1000;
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

async function resolveInputFile(raw: string, cwd: string, projectDir: string): Promise<string | null> {
  const fromCwd = path.resolve(cwd, raw);
  const sCwd = await stat(fromCwd).catch(() => null);
  if (sCwd?.isFile()) return fromCwd;
  if (!path.isAbsolute(raw) && path.resolve(projectDir) !== path.resolve(cwd)) {
    const fromProject = path.resolve(projectDir, raw);
    const sProject = await stat(fromProject).catch(() => null);
    if (sProject?.isFile()) return fromProject;
  }
  return null;
}

async function probeDisplayMeta(
  ffprobePath: string,
  exec: ExecFn,
  filePath: string,
  fallback: { width: number; height: number; fps: number },
): Promise<{ width: number; height: number; fpsRational: string | undefined }> {
  const res = await exec(ffprobePath, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate:stream_tags=rotate:stream_side_data=rotation',
    '-print_format', 'json',
    filePath,
  ]);
  if (res.exitCode !== 0) {
    return { width: fallback.width, height: fallback.height, fpsRational: undefined };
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
    if (!s) return { width: fallback.width, height: fallback.height, fpsRational: undefined };
    let width = s.width ?? fallback.width;
    let height = s.height ?? fallback.height;
    const rotRaw = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate;
    const rotation = rotRaw !== undefined ? Number(rotRaw) : 0;
    if (Number.isFinite(rotation) && Math.abs(Math.round(rotation)) % 180 === 90) {
      [width, height] = [height, width];
    }
    const validRate = (r: string | undefined) => Boolean(r && /^\d+(?:\/[1-9]\d*)?$/.test(r) && r !== '0/0' && r !== '0/1');
    const fpsRational = validRate(s.avg_frame_rate)
      ? s.avg_frame_rate
      : validRate(s.r_frame_rate)
        ? s.r_frame_rate
        : undefined;
    return { width, height, fpsRational };
  } catch {
    return { width: fallback.width, height: fallback.height, fpsRational: undefined };
  }
}

function clampEven(value: number, min: number, max: number): number {
  const even = Math.ceil(value / 2) * 2;
  return Math.max(min, Math.min(max, even));
}

const ALLOWED_FONT_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2']);

async function computeVfxCacheKey(
  payload: Record<string, unknown>,
  filePaths: Array<string | undefined>,
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(payload));
  for (const fp of filePaths) {
    if (!fp) continue;
    const st = await stat(fp);
    hash.update(`\0${path.resolve(fp)}:${st.size}:${Math.trunc(st.mtimeMs)}`);
  }
  return hash.digest('hex').slice(0, 24);
}

/** Lists built-in Tier 3 Blender VFX presets and probes local Blender availability. */
export async function listVfxPresets(overrides: Partial<VfxDeps> = {}): Promise<VfxPresetsResult> {
  const env = overrides.env ?? process.env;
  const exec = overrides.exec ?? createExec();
  const blender = await detectBlender({ env, exec, ...overrides.engineDetect });
  return vfxPresetsResultSchema.parse({
    ok: true,
    blender,
    presets: [...VFX_PRESETS],
  });
}

/**
 * Renders a Tier 3 Blender 4.x/5.x headless hero shot, 32-bit filmic compositor pass,
 * existing `.blend` scene, or custom Python scene script into a verified BT.709 MP4/MOV or
 * transparent ProRes 4444 / VP9 overlay.
 */
export async function renderVfx(
  options: VfxRenderOptions,
  overrides: Partial<VfxDeps> = {},
): Promise<VfxRenderResult> {
  const env = overrides.env ?? process.env;
  const deps: VfxDeps = {
    cwd: process.cwd(),
    exec: createExec(),
    env,
    resolve: {},
    engineDetect: {},
    ...overrides,
  };

  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? deps.cwd}`);
  }

  const modeCount = [options.preset, options.blend, options.script].filter((v) => v !== undefined).length;
  if (modeCount === 0) {
    throw new BayaanError(
      `Specify exactly one render source: --preset <${VFX_PRESET_IDS.join('|')}>, --blend <scene.blend>, or --script <scene.py>.`,
    );
  }
  if (modeCount > 1) {
    throw new BayaanError('Cannot combine --preset, --blend, and --script; pick exactly one.');
  }

  const mode: 'preset' | 'blend' | 'script' =
    options.preset !== undefined ? 'preset' : options.blend !== undefined ? 'blend' : 'script';
  const preset = options.preset !== undefined ? parsePreset(options.preset) : null;

  if (options.duration !== undefined && options.toFrame !== undefined) {
    throw new BayaanError('Cannot combine --duration with --to-frame; specify either --duration or --to-frame.');
  }

  const outPath = path.resolve(projectDir, options.out);
  if (!isWithin(projectDir, outPath) || outPath === projectDir) {
    throw new BayaanError(`--out must be a file path inside the project directory (${projectDir}); got ${options.out}.`);
  }
  const outExt = path.extname(outPath).toLowerCase();
  if (outExt !== '.mp4' && outExt !== '.mov' && outExt !== '.webm') {
    throw new BayaanError(`--out must end with ".mp4", ".mov", or ".webm" (got ${options.out}).`);
  }
  // Auto-enable alpha transparency for title-3d .mov overlays unless explicitly overridden (e.g. transparent: false).
  const transparent =
    options.transparent !== undefined
      ? Boolean(options.transparent)
      : preset === 'title-3d' && outExt === '.mov';

  if (preset === 'filmic-grade' && transparent) {
    throw new BayaanError('`--preset filmic-grade` operates on an opaque video input and cannot be combined with `--transparent`.');
  }
  if (transparent && outExt === '.mp4') {
    throw new BayaanError('`--transparent` requires an alpha-capable container: use `.mov` (ProRes 4444) or `.webm` (VP9), not `.mp4`.');
  }
  await assertNoSymlinkWithin(projectDir, outPath, 'write');
  const existingOut = await stat(outPath).catch(() => null);
  if (existingOut?.isDirectory()) {
    throw new BayaanError(`--out must be a file path, not an existing directory: ${options.out}`);
  }

  // Validate optional file inputs upfront.
  let blendPath: string | undefined;
  if (options.blend !== undefined) {
    const resolved = await resolveInputFile(options.blend, deps.cwd, projectDir);
    if (!resolved) throw new BayaanError(`Blend file not found: ${options.blend}`);
    blendPath = resolved;
    if (path.extname(blendPath).toLowerCase() !== '.blend') {
      throw new BayaanError(`--blend must point to a .blend file (got ${options.blend}).`);
    }
    if (await isSameFile(blendPath, outPath)) throw new BayaanError('--out cannot overwrite --blend.');
  }

  let userScriptPath: string | undefined;
  if (options.script !== undefined) {
    userScriptPath = path.resolve(projectDir, options.script);
    if (!isWithin(projectDir, userScriptPath)) {
      throw new BayaanError(`--script must stay inside the project directory (${projectDir}); got ${options.script}.`);
    }
    await assertNoSymlinkWithin(projectDir, userScriptPath, 'read');
    const s = await stat(userScriptPath).catch(() => null);
    if (!s?.isFile()) throw new BayaanError(`Python script not found: ${options.script}`);
    if (path.extname(userScriptPath).toLowerCase() !== '.py') {
      throw new BayaanError(`--script must point to a .py file (got ${options.script}).`);
    }
    if (await isSameFile(userScriptPath, outPath)) throw new BayaanError('--out cannot overwrite --script.');
  }

  let fontPath: string | undefined;
  if (options.font !== undefined) {
    const resolved = await resolveInputFile(options.font, deps.cwd, projectDir);
    if (!resolved) throw new BayaanError(`Font file not found: ${options.font}`);
    const fontExt = path.extname(resolved).toLowerCase();
    if (!ALLOWED_FONT_EXTS.has(fontExt)) {
      throw new BayaanError(`--font must be a .ttf, .otf, .woff, or .woff2 font file (got ${options.font}).`);
    }
    fontPath = resolved;
    if (await isSameFile(fontPath, outPath)) throw new BayaanError('--out cannot overwrite --font.');
  }

  let texturePath: string | undefined;
  if (options.texture !== undefined) {
    const resolved = await resolveInputFile(options.texture, deps.cwd, projectDir);
    if (!resolved) throw new BayaanError(`Texture file not found: ${options.texture}`);
    texturePath = resolved;
    if (await isSameFile(texturePath, outPath)) throw new BayaanError('--out cannot overwrite --texture.');
  }

  let inputPath: string | undefined;
  if (preset === 'filmic-grade' && !options.input) {
    throw new BayaanError('`--preset filmic-grade` requires `--input <video>` to composite through Blender.');
  }
  if (options.input !== undefined) {
    const resolved = await resolveInputFile(options.input, deps.cwd, projectDir);
    if (!resolved) throw new BayaanError(`Input video not found: ${options.input}`);
    inputPath = resolved;
    if (await isSameFile(inputPath, outPath)) throw new BayaanError('--out cannot overwrite --input.');
  }

  const explicitRenderEngine =
    options.renderEngine !== undefined
      ? parseEnum(options.renderEngine, '--render-engine', VFX_RENDER_ENGINES, 'cycles')
      : undefined;
  const rawEngine = parseEnum(options.engine, '--engine', ['auto', 'eevee', 'cycles'] as const, 'auto');
  if (explicitRenderEngine !== undefined && rawEngine !== 'auto' && rawEngine !== explicitRenderEngine) {
    throw new BayaanError(
      `Conflicting --engine "${rawEngine}" and --render-engine "${explicitRenderEngine}"; specify only one or use matching values.`,
    );
  }
  const renderEngine =
    explicitRenderEngine ?? (rawEngine === 'eevee' ? 'eevee' : mode === 'blend' ? undefined : 'cycles');
  const engine: 'auto' | 'eevee' | 'cycles' =
    explicitRenderEngine ?? (rawEngine !== 'auto' ? rawEngine : mode === 'blend' ? 'auto' : 'cycles');
  const draft = Boolean(options.draft);
  const useCache = Boolean(options.cache);
  // In --blend mode, omit samples/device/look unless explicitly requested so the .blend file's authored settings stay intact.
  const device =
    options.device !== undefined
      ? parseEnum(options.device, '--device', ['auto', 'cpu', 'gpu'] as const, 'auto')
      : mode === 'blend'
        ? undefined
        : 'auto';
  const look =
    options.look !== undefined
      ? parseEnum(options.look, '--look', ['agx', 'filmic', 'standard'] as const, 'agx')
      : mode === 'blend'
        ? undefined
        : 'agx';
  const defaultSamples = draft ? 8 : 32;
  const samples =
    options.samples !== undefined
      ? parseIntInRange(options.samples, '--samples', defaultSamples, 1, 4096)
      : mode === 'blend'
        ? draft
          ? 8
          : undefined
        : defaultSamples;
  const crf = parseIntInRange(options.crf, '--crf', 18, 0, 51);
  const timeoutMs = parseBlenderTimeoutMs(options.timeout, deps.env);
  const exposure = parseFloatInRange(options.exposure, '--exposure', 0, -3, 3);
  const bloom = parseFloatInRange(options.bloom, '--bloom', 0.35, 0, 1);
  const dispersion = parseFloatInRange(options.dispersion, '--dispersion', 0.004, 0, 0.05);
  const vignette = parseFloatInRange(options.vignette, '--vignette', 0.2, 0, 1);
  const material =
    options.material !== undefined
      ? parseEnum(options.material, '--material', VFX_TITLE_MATERIALS, 'metallic')
      : undefined;
  const tracking =
    options.tracking !== undefined
      ? parseFloatInRange(options.tracking, '--tracking', 1.05, 0.5, 3)
      : preset === 'title-3d'
        ? 1.05
        : undefined;
  const textScale =
    options.scale !== undefined ? parseFloatInRange(options.scale, '--scale', 1, 0.2, 3) : undefined;
  const yOffset =
    options.yOffset !== undefined ? parseFloatInRange(options.yOffset, '--y-offset', 0, -2, 2) : undefined;
  const framing =
    options.framing !== undefined
      ? parseEnum(options.framing, '--framing', VFX_DEVICE_FRAMINGS, 'hero')
      : undefined;
  const lighting =
    options.lighting !== undefined
      ? parseEnum(options.lighting, '--lighting', VFX_DEVICE_LIGHTINGS, 'dark')
      : undefined;
  const accentRgb = parseHexToLinearRgb(options.accent ?? '#38BDF8', '--accent');
  const rawBg = options.bg ?? '#090D16';
  const bgRgb = parseHexToLinearRgb(rawBg, '--bg');
  const isDefaultBg = rawBg.trim().toUpperCase() === '#090D16';

  // Optional single-source-of-timing-truth sync from src/timeline.ts via --scene-id.
  let sceneFps: number | undefined;
  let sceneDurationS: number | undefined;
  if (options.sceneId !== undefined) {
    const timelinePath = path.resolve(projectDir, 'src/timeline.ts');
    await assertNoSymlinkWithin(projectDir, timelinePath, 'read');
    let src: string;
    try {
      src = await readFile(timelinePath, 'utf8');
    } catch (error) {
      throw new BayaanError(
        `--scene-id "${options.sceneId}" requires src/timeline.ts in ${projectDir}: ${(error as Error).message}`,
      );
    }
    const timeline = parseAudioTimeline(src);
    const range = timeline.ranges.get(options.sceneId);
    if (!range) {
      throw new BayaanError(`Unknown --scene-id "${options.sceneId}" in src/timeline.ts.`);
    }
    sceneFps = timeline.fps;
    sceneDurationS = range.durationInFrames / timeline.fps;
  }

  // Probe Blender + FFmpeg + ffprobe before doing any heavy work.
  const blender = await detectBlender({ env: deps.env, exec: deps.exec, ...deps.engineDetect });
  if (!blender.found || !blender.path) {
    const envHint = deps.env.BAYAAN_BLENDER?.trim();
    throw new MissingDependencyError(
      envHint
        ? `Blender could not be executed from BAYAAN_BLENDER="${envHint}". Verify the path or install Blender 4.2+/5.x.`
        : 'Blender was not found on PATH, BAYAAN_BLENDER, macOS Blender.app, or Windows Blender Foundation directories. Install open-source Blender 4.2+/5.x (https://www.blender.org) or set BAYAAN_BLENDER=/path/to/blender.',
    );
  }

  const [ffmpeg, ffprobe] = await Promise.all([
    resolveFfmpeg({ exec: deps.exec, ...deps.resolve }),
    resolveFfprobe({ exec: deps.exec, ...deps.resolve }),
  ]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const warnings: string[] = [];
  const major = parseBlenderMajorVersion(blender.version);
  if (major !== null && major < 4) {
    warnings.push(
      `Detected Blender ${blender.version}; Blender 4.2+ / 5.x is recommended for AgX view transform and modern compositor nodes.`,
    );
  }

  let inputInfo: Awaited<ReturnType<typeof probeMedia>> | null = null;
  let displayMeta: { width: number; height: number; fpsRational: string | undefined } | null = null;
  if (inputPath) {
    inputInfo = await probeMedia(tools, inputPath);
    displayMeta = await probeDisplayMeta(ffprobe.path, deps.exec, inputPath, {
      width: inputInfo.width,
      height: inputInfo.height,
      fps: inputInfo.fps,
    });
  }

  const defaultWidth = displayMeta ? clampEven(displayMeta.width, 64, 7680) : 1920;
  const defaultHeight = displayMeta ? clampEven(displayMeta.height, 64, 4320) : 1080;
  const rawDefaultFps = sceneFps ?? inputInfo?.fps ?? 30;
  const defaultFps = Math.max(1, Math.min(120, rawDefaultFps));
  const defaultDuration = sceneDurationS ?? inputInfo?.duration ?? 4;

  const width = parseEvenInt(options.width, '--width', defaultWidth, 64, 7680);
  const height = parseEvenInt(options.height, '--height', defaultHeight, 64, 4320);
  const fps = parseFloatInRange(options.fps, '--fps', defaultFps, 1, 120);
  const fpsRational =
    options.fps === undefined && sceneFps === undefined && displayMeta?.fpsRational
      ? displayMeta.fpsRational
      : undefined;

  if (preset === 'filmic-grade' && inputInfo && Math.abs(fps - inputInfo.fps) > 0.05) {
    warnings.push(
      `--fps (${fps}) differs from input video fps (${inputInfo.fps}); rendered video speed and audio sync may drift.`,
    );
  }

  let frameStart: number;
  let frameEnd: number;
  if (options.fromFrame !== undefined || options.toFrame !== undefined) {
    frameStart = parseIntInRange(options.fromFrame, '--from-frame', 1, 1, 1_000_000);
    if (options.toFrame !== undefined) {
      frameEnd = parseIntInRange(options.toFrame, '--to-frame', frameStart, 1, 1_000_000);
    } else {
      if (options.duration === undefined && defaultDuration > 120) {
        throw new BayaanError(
          `Default duration (${defaultDuration}s) exceeds the 120s limit; pass --duration <= 120 or explicit --to-frame.`,
        );
      }
      const durationS = parseFloatInRange(options.duration, '--duration', defaultDuration, 0, 120, { exclusiveMin: true });
      const computedEnd = frameStart + Math.max(1, Math.round(durationS * fps)) - 1;
      if (computedEnd > 1_000_000) {
        throw new BayaanError(`Computed end frame (${computedEnd}) exceeds maximum 1000000; lower --from-frame or --duration.`);
      }
      frameEnd = computedEnd;
    }
    if (frameEnd < frameStart) {
      throw new BayaanError(`--to-frame (${frameEnd}) must be >= --from-frame (${frameStart}).`);
    }
  } else {
    if (options.duration === undefined && defaultDuration > 120) {
      throw new BayaanError(
        `Default duration (${defaultDuration}s) exceeds the 120s limit; pass --duration <= 120 or explicit --from-frame/--to-frame.`,
      );
    }
    const durationS = parseFloatInRange(options.duration, '--duration', defaultDuration, 0, 120, { exclusiveMin: true });
    frameStart = 1;
    frameEnd = Math.max(1, Math.round(durationS * fps));
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  const nonce = randomBytes(6).toString('hex');
  const stagedOut = path.join(path.dirname(outPath), `.bayaan-vfx-${process.pid}-${nonce}${outExt}`);

  const baseJobPayload = {
    mode,
    ...(preset ? { preset } : {}),
    width,
    height,
    fps,
    ...(fpsRational ? { fpsRational } : {}),
    frameStart,
    frameEnd,
    transparent,
    engine,
    ...(renderEngine !== undefined ? { renderEngine } : {}),
    ...(samples !== undefined ? { samples } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(look !== undefined ? { look } : {}),
    ...(draft ? { draft: true } : {}),
    ...(options.text !== undefined ? { text: options.text } : {}),
    ...(fontPath ? { fontPath } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(tracking !== undefined ? { tracking } : {}),
    ...(textScale !== undefined ? { textScale } : {}),
    ...(yOffset !== undefined ? { yOffset } : {}),
    ...(framing !== undefined ? { framing } : {}),
    ...(lighting !== undefined ? { lighting } : {}),
    accentRgb,
    ...(preset === 'device-stage' && (lighting === 'studio' || lighting === 'bright') && isDefaultBg ? {} : { bgRgb }),
    ...(texturePath ? { texturePath } : {}),
    ...(inputPath ? { inputPath } : {}),
    exposure,
    bloom,
    dispersion,
    vignette,
  };

  let cacheFilePath: string | undefined;
  if (useCache) {
    const cacheDir = path.join(projectDir, '.bayaan', 'cache', 'vfx');
    await assertNoSymlinkWithin(projectDir, cacheDir, 'write');
    const driverHash = createHash('sha256').update(BLENDER_VFX_DRIVER_SCRIPT).digest('hex').slice(0, 16);
    const cacheKey = await computeVfxCacheKey(
      { driverHash, blenderVersion: blender.version, outExt, crf, job: baseJobPayload },
      [blendPath, userScriptPath, texturePath, inputPath, fontPath],
    );
    cacheFilePath = path.join(cacheDir, `${cacheKey}${outExt}`);
    await assertNoSymlinkWithin(projectDir, cacheFilePath, 'read');
    const cachedStat = await stat(cacheFilePath).catch(() => null);
    if (cachedStat?.isFile() && cachedStat.size > 0) {
      await copyFile(cacheFilePath, stagedOut);
      await rename(stagedOut, outPath);
      const outInfo = await probeMedia(tools, outPath);
      return vfxRenderResultSchema.parse({
        ok: true,
        mode,
        preset,
        blenderVersion: blender.version,
        engine,
        out: displayPath(outPath, deps.cwd),
        transparent,
        width: outInfo.width,
        height: outInfo.height,
        fps: outInfo.fps,
        frames: frameEnd - frameStart + 1,
        duration: outInfo.duration,
        hasAudio: outInfo.audioStreams.length > 0,
        cached: true,
        warnings,
      });
    }
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), 'bayaan-vfx-'));
  const framesDir = path.join(tempDir, 'frames');

  try {
    await mkdir(framesDir, { recursive: true });

    const jobConfig = vfxJobConfigSchema.parse({
      ...baseJobPayload,
      framesDir,
    });

    const configPath = path.join(tempDir, 'bayaan-vfx-config.json');
    await writeFile(configPath, `${JSON.stringify(jobConfig, null, 2)}\n`, 'utf8');

    let scriptPath: string;
    if (mode === 'script' && userScriptPath) {
      scriptPath = userScriptPath;
    } else {
      scriptPath = path.join(tempDir, 'bayaan_vfx_driver.py');
      await writeFile(scriptPath, BLENDER_VFX_DRIVER_SCRIPT, 'utf8');
    }

    const blenderArgs = buildBlenderArgs({ mode, blendPath, scriptPath, configPath });
    const blenderRes = await deps.exec(blender.path, blenderArgs, { env: deps.env, timeout: timeoutMs });
    if (blenderRes.exitCode !== 0) {
      const detail = blenderRes.stderr.trim() || blenderRes.stdout.trim();
      throw new BayaanError(`Blender render failed (exit ${blenderRes.exitCode}):\n${detail}`);
    }

    const renderedPngs = (await readdir(framesDir))
      .filter((name) => name.toLowerCase().endsWith('.png'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

    if (renderedPngs.length === 0) {
      throw new BayaanError(
        `Blender exited 0 but produced no PNG frames in ${framesDir}. Ensure the script/scene writes PNG frames to config.framesDir.`,
      );
    }

    const expectedFrames = frameEnd - frameStart + 1;
    if (renderedPngs.length !== expectedFrames) {
      warnings.push(
        `Blender produced ${renderedPngs.length} PNG frame(s), expected ${expectedFrames} for frames ${frameStart}..${frameEnd}.`,
      );
    }

    // Normalize frame sequence to contiguous 1-based numbering and reject empty/corrupt 0-byte frames.
    const seqDir = path.join(tempDir, 'seq');
    await mkdir(seqDir, { recursive: true });
    for (let i = 0; i < renderedPngs.length; i++) {
      const from = path.join(framesDir, renderedPngs[i]!);
      const st = await stat(from);
      if (st.size === 0) {
        throw new BayaanError(`Blender produced an empty 0-byte PNG frame (${renderedPngs[i]}).`);
      }
      const to = path.join(seqDir, `bayaan_${String(i + 1).padStart(6, '0')}.png`);
      await rename(from, to);
    }

    const hasInputAudio = Boolean(inputPath && inputInfo && inputInfo.audioStreams.length > 0);
    if (hasInputAudio && outExt === '.webm') {
      warnings.push('Input audio track omitted because --out is .webm (use .mp4 or .mov to preserve AAC audio).');
    }
    const carryAudio = hasInputAudio && outExt !== '.webm';

    const framerateArg = fpsRational ?? String(fps);
    const ffmpegArgs: string[] = [
      '-f',
      'image2',
      '-framerate',
      framerateArg,
      '-start_number',
      '1',
      '-i',
      path.join(escapeImagePattern(seqDir), 'bayaan_%06d.png'),
    ];
    if (carryAudio && inputPath) {
      const audioStartS = (frameStart - 1) / fps;
      const renderedDurationS = renderedPngs.length / fps;
      if (audioStartS > 0) {
        ffmpegArgs.push('-ss', audioStartS.toFixed(6));
      }
      ffmpegArgs.push('-t', renderedDurationS.toFixed(6), '-i', inputPath);
    }

    ffmpegArgs.push('-map', '0:v:0');
    if (carryAudio) {
      ffmpegArgs.push('-map', '1:a:0');
    }

    if (transparent && outExt === '.mov') {
      ffmpegArgs.push(
        '-vf',
        'format=rgba,scale=out_color_matrix=bt709:out_range=tv',
        '-c:v',
        'prores_ks',
        '-profile:v',
        '4444',
        '-pix_fmt',
        'yuva444p10le',
        '-alpha_bits',
        '16',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
        '-movflags',
        '+write_colr',
      );
    } else if (transparent && outExt === '.webm') {
      ffmpegArgs.push(
        '-vf',
        'format=rgba,pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:0x00000000,scale=out_color_matrix=bt709:out_range=tv',
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuva420p',
        '-crf',
        String(crf),
        '-b:v',
        '0',
        '-auto-alt-ref',
        '0',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
      );
    } else if (outExt === '.webm') {
      ffmpegArgs.push(
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        String(crf),
        '-b:v',
        '0',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
      );
    } else {
      ffmpegArgs.push(
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        String(crf),
        '-pix_fmt',
        'yuv420p',
        '-x264-params',
        'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=off',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
        '-movflags',
        '+faststart',
      );
    }

    if (carryAudio) {
      ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k');
    } else {
      ffmpegArgs.push('-an');
    }
    ffmpegArgs.push(stagedOut);

    await runFfmpeg(tools, ffmpegArgs, 'encoding Blender VFX frame sequence');
    await rename(stagedOut, outPath);

    if (cacheFilePath) {
      await mkdir(path.dirname(cacheFilePath), { recursive: true });
      const stagedCache = path.join(path.dirname(cacheFilePath), `.bayaan-cache-${process.pid}-${nonce}${outExt}`);
      try {
        await copyFile(outPath, stagedCache);
        await rename(stagedCache, cacheFilePath);
      } catch {
        await rm(stagedCache, { force: true }).catch(() => undefined);
      }
    }

    const outInfo = await probeMedia(tools, outPath);
    return vfxRenderResultSchema.parse({
      ok: true,
      mode,
      preset,
      blenderVersion: blender.version,
      engine,
      out: displayPath(outPath, deps.cwd),
      transparent,
      width: outInfo.width,
      height: outInfo.height,
      fps: outInfo.fps,
      frames: renderedPngs.length,
      duration: outInfo.duration,
      hasAudio: outInfo.audioStreams.length > 0,
      cached: false,
      warnings,
    });
  } catch (error) {
    await rm(stagedOut, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runVfxPresets(output: Output, overrides: Partial<VfxDeps> = {}): Promise<ExitCodeValue> {
  const result = await listVfxPresets(overrides);
  output.result(result);
  output.info(
    result.blender.found
      ? `[ok ] Blender ${result.blender.version ?? ''} found (${result.blender.path})`.replace('  ', ' ')
      : '[-- ] Blender not found (install Blender 4.2+/5.x or set BAYAAN_BLENDER)',
  );
  for (const p of result.presets) {
    output.info(`  ${p.id.padEnd(14)} ${p.title} — ${p.description}`);
  }
  return ExitCode.Ok;
}

export async function runVfxRender(
  options: VfxRenderOptions,
  output: Output,
  overrides: Partial<VfxDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const loggedExec: ExecFn = (file, args, opts) =>
    baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const result = await renderVfx(options, { ...overrides, exec: loggedExec });
  output.result(result);
  output.info(
    `Rendered Blender VFX (${result.preset ?? result.mode}) → ${result.out} ` +
      `(${result.width}x${result.height} @ ${result.fps} fps, ${result.frames} frames, ${result.duration}s)`,
  );
  for (const warning of result.warnings) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

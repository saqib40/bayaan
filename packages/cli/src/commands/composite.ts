import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { buildMltProfile, buildMltXml } from '../edit/mlt.js';
import { DEFAULT_EDIT_CONFIG, loadEditGraph, type EditTransition, type ResolvedEdit } from '../edit/schema.js';
import { detectMelt, type EngineDetectDeps } from '../engines/detect.js';
import { BayaanError, ExitCode, MissingDependencyError, type ExitCodeValue } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { probeMedia } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export type CompositeEngine = 'auto' | 'ffmpeg' | 'melt';

export interface CompositeOptions {
  edit?: string;
  out: string;
  engine?: string;
  crf?: string;
  snapBeats?: string;
  snapTolerance?: number | string;
  loudnorm?: string | number | boolean;
  project?: string;
}

export interface CompositeDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  engineDetect: Partial<EngineDetectDeps>;
}

export const snappedCutSchema = z.object({
  clipId: z.string(),
  originalS: z.number(),
  snappedS: z.number(),
  deltaS: z.number(),
  beatStrength: z.number().nullable(),
});

export type SnappedCut = z.infer<typeof snappedCutSchema>;

export const compositeResultSchema = z.object({
  ok: z.literal(true),
  engine: z.enum(['ffmpeg', 'melt']),
  edit: z.string(),
  out: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  duration: z.number(),
  clips: z.number().int(),
  overlays: z.number().int(),
  hasAudio: z.boolean(),
  snappedCuts: z.array(snappedCutSchema).optional(),
  loudnormTargetLufs: z.number().optional(),
  warnings: z.array(z.string()),
});

export type CompositeResult = z.infer<typeof compositeResultSchema>;

export interface CompositeGraphResult {
  inputArgs: string[];
  filterComplex: string;
  videoOutPad: string;
  audioOutPad: string | null;
  warnings: string[];
}

function mapXfadeTransition(type: EditTransition['type']): string {
  switch (type) {
    case 'dissolve':
      return 'fade';
    case 'fadeblack':
      return 'fadeblack';
    case 'wipeleft':
      return 'wipeleft';
    case 'wiperight':
      return 'wiperight';
    case 'slideleft':
      return 'slideleft';
    case 'slideright':
      return 'slideright';
  }
}

function fitFilter(width: number, height: number, fit: 'cover' | 'contain'): string {
  if (fit === 'contain') {
    return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
  }
  return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
}

function overlayDecoderArgs(codec: string | null | undefined, absSrc: string): string[] {
  const c = codec?.toLowerCase();
  const ext = path.extname(absSrc).toLowerCase();
  if (c === 'vp9' || (!c && ext === '.webm')) return ['-c:v', 'libvpx-vp9'];
  if (c === 'vp8') return ['-c:v', 'libvpx'];
  return [];
}

/** Chains FFmpeg `atempo` stages (each in [0.5, 2.0]) for any speed multiplier in [0.05, 16]. */
function buildAtempoChain(speed: number): string {
  if (Math.abs(speed - 1) <= 1e-4) return '';
  const stages: number[] = [];
  let rem = speed;
  while (rem > 2.0) {
    stages.push(2.0);
    rem /= 2.0;
  }
  while (rem < 0.5) {
    stages.push(0.5);
    rem /= 0.5;
  }
  stages.push(roundSeconds(rem, 4));
  return stages.map((s) => `atempo=${s}`).join(',');
}

export interface BeatPoint {
  time: number;
  strength: number | null;
}

/** Parses `beats.json` produced by `bayaan analyze` (`{ beats: [{ time, strength }] }` or `{ beats: number[] }`). */
export function parseBeatsJson(raw: unknown): BeatPoint[] {
  const obj = raw as { beats?: unknown };
  if (!obj || !Array.isArray(obj.beats)) {
    throw new BayaanError('Beats file must be JSON with a "beats" array (e.g. .bayaan/reference/<name>/beats.json).');
  }
  const out: BeatPoint[] = [];
  for (const item of obj.beats) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      out.push({ time: item, strength: null });
    } else if (item && typeof item === 'object' && typeof (item as { time?: unknown }).time === 'number') {
      const t = (item as { time: number }).time;
      const st = (item as { strength?: unknown }).strength;
      if (Number.isFinite(t) && t >= 0) {
        out.push({ time: t, strength: typeof st === 'number' && Number.isFinite(st) ? st : null });
      }
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * Snaps internal cut boundaries of a ResolvedEdit to the strongest beat within `toleranceS`
 * while preserving total edit duration, minimum clip length (0.25s), transition safety, and source EOF bounds.
 */
export function snapEditCutsToBeats(
  edit: ResolvedEdit,
  beats: readonly BeatPoint[],
  options: { toleranceS?: number; clipSourceDurations?: readonly (number | undefined)[] } = {},
): { edit: ResolvedEdit; snappedCuts: SnappedCut[] } {
  const toleranceS = options.toleranceS ?? 0.45;
  if (edit.clips.length < 2 || beats.length === 0 || toleranceS <= 0) {
    return { edit, snappedCuts: [] };
  }

  const MIN_CLIP_S = 0.25;
  const EOF_TOL = 0.05;
  const clips = edit.clips.map((c) => ({ ...c }));
  const snappedCuts: SnappedCut[] = [];

  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1]!;
    const curr = clips[i]!;
    const cutS = curr.timelineStartS;
    const candidates = beats.filter((b) => Math.abs(b.time - cutS) <= toleranceS);
    if (candidates.length === 0) continue;

    // Prefer strongest beat within tolerance; break ties by smallest time delta.
    candidates.sort((a, b) => {
      const sa = a.strength ?? 0.5;
      const sb = b.strength ?? 0.5;
      if (Math.abs(sb - sa) > 0.05) return sb - sa;
      return Math.abs(a.time - cutS) - Math.abs(b.time - cutS);
    });

    const chosen = candidates[0]!;
    // Quantize snapped cut points to exact integer edit frames so FFmpeg xfade and MLT frame plans never drift by +1f.
    const snappedTime = roundSeconds(Math.round(chosen.time * edit.fps) / edit.fps, 4);
    const delta = roundSeconds(snappedTime - cutS, 4);
    if (Math.abs(delta) < 0.005) continue;

    const nextPrevDur = roundSeconds(prev.durationS + delta, 4);
    const nextCurrDur = roundSeconds(curr.durationS - delta, 4);
    const minPrev = Math.max(MIN_CLIP_S, (prev.transitionIn?.durationS ?? 0) + (curr.transitionIn?.durationS ?? 0) + 0.06);
    const nextTrans = clips[i + 1]?.transitionIn?.durationS ?? 0;
    const minCurr = Math.max(MIN_CLIP_S, (curr.transitionIn?.durationS ?? 0) + nextTrans + 0.06);
    if (nextPrevDur < minPrev || nextCurrDur < minCurr) continue;

    const prevSpeed = prev.speed ?? 1;
    const nextPrevOut = roundSeconds(prev.inS + nextPrevDur * prevSpeed, 4);
    const prevSrcDur = options.clipSourceDurations?.[i - 1];
    if (!prev.loop && prevSrcDur !== undefined && nextPrevOut > prevSrcDur + EOF_TOL) continue;

    const currSpeed = curr.speed ?? 1;
    const nextCurrOut = roundSeconds(curr.inS + nextCurrDur * currSpeed, 4);
    const currSrcDur = options.clipSourceDurations?.[i];
    if (!curr.loop && currSrcDur !== undefined && nextCurrOut > currSrcDur + EOF_TOL) continue;

    prev.durationS = nextPrevDur;
    prev.outS = nextPrevOut;
    prev.timelineEndS = roundSeconds(prev.timelineStartS + nextPrevDur, 4);
    curr.timelineStartS = snappedTime;
    curr.durationS = nextCurrDur;
    curr.outS = nextCurrOut;
    curr.timelineEndS = roundSeconds(curr.timelineStartS + nextCurrDur, 4);

    snappedCuts.push({
      clipId: curr.id,
      originalS: cutS,
      snappedS: curr.timelineStartS,
      deltaS: delta,
      beatStrength: chosen.strength,
    });
  }

  return {
    edit: { ...edit, clips },
    snappedCuts,
  };
}

export function parseSnapTolerance(raw: number | string | undefined): number {
  if (raw === undefined) return 0.45;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 5) {
      throw new BayaanError(`--snap-tolerance must be a number in (0, 5] seconds (got ${raw}).`);
    }
    return raw;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BayaanError('--snap-tolerance must be a number in (0, 5] seconds (got empty value).');
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val <= 0 || val > 5) {
    throw new BayaanError(`--snap-tolerance must be a number in (0, 5] seconds (got ${raw}).`);
  }
  return val;
}

export interface LoadAndSnapEditBeatsOptions {
  beatsFile: string;
  tolerance?: number | string;
  projectDir: string;
  cwd?: string;
  clipSourceDurations?: readonly (number | undefined)[];
  tools?: MediaTools;
}

/**
 * Loads a `beats.json` file (resolving relative to `cwd` then `projectDir`), optionally probes clip
 * source durations for EOF safety, and snaps internal edit cuts to exact edit frames.
 * Shared by `bayaan composite --snap-beats` and `bayaan audio build --edit --snap-beats` so visual
 * cuts and SFX/score cues land on the exact same quantized frame.
 */
export async function loadAndSnapEditBeats(
  edit: ResolvedEdit,
  options: LoadAndSnapEditBeatsOptions,
): Promise<{ edit: ResolvedEdit; snappedCuts: SnappedCut[] }> {
  const toleranceS = parseSnapTolerance(options.tolerance);
  const cwd = options.cwd ?? process.cwd();
  const fromCwd = path.resolve(cwd, options.beatsFile);
  const fromProj = path.resolve(options.projectDir, options.beatsFile);
  const beatsPath = (await stat(fromCwd).catch(() => null))?.isFile()
    ? fromCwd
    : (await stat(fromProj).catch(() => null))?.isFile()
      ? fromProj
      : null;
  if (!beatsPath) {
    throw new BayaanError(`Beats file not found for --snap-beats: ${options.beatsFile}`);
  }
  let beatsRaw: unknown;
  try {
    beatsRaw = JSON.parse(await readFile(beatsPath, 'utf8'));
  } catch (error) {
    throw new BayaanError(`Could not parse --snap-beats JSON (${options.beatsFile}): ${(error as Error).message}`);
  }
  const beats = parseBeatsJson(beatsRaw);

  let clipSourceDurations = options.clipSourceDurations;
  if (clipSourceDurations === undefined && edit.clips.length >= 2) {
    let tools = options.tools;
    if (!tools) {
      const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
      tools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: createExec() };
    }
    clipSourceDurations = await Promise.all(
      edit.clips.map(async (clip) => {
        const info = await stat(clip.absSrc).catch(() => null);
        if (!info?.isFile()) return undefined;
        const probed = await probeMedia(tools!, clip.absSrc);
        return probed.duration;
      }),
    );
  }

  return snapEditCutsToBeats(edit, beats, { toleranceS, clipSourceDurations });
}

export const DEFAULT_COMPOSITE_LOUDNORM_LUFS = -14;

/** Parses `--loudnorm [targetLufs]` into target integrated LUFS in [-30, -5], or undefined when disabled. */
export function parseLoudnorm(raw: string | number | boolean | undefined): number | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) return DEFAULT_COMPOSITE_LOUDNORM_LUFS;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < -30 || raw > -5) {
      throw new BayaanError(`--loudnorm must be a number between -30 and -5 LUFS (got ${raw}).`);
    }
    return raw;
  }
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_COMPOSITE_LOUDNORM_LUFS;
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < -30 || val > -5) {
    throw new BayaanError(`--loudnorm must be a number between -30 and -5 LUFS (got ${raw}).`);
  }
  return val;
}

export interface CompositeFilterGraphOptions {
  hasXfade: boolean;
  clipHasAudio: readonly boolean[];
  overlayVideoCodecs?: readonly (string | null)[];
  loudnormTargetLufs?: number;
}

/**
 * Compiles a ResolvedEdit into deterministic FFmpeg input arguments and a `filter_complex` graph
 * supporting trimmed base clips, xfade dissolves (with duration-preserving hard-cut fallback when
 * FFmpeg lacks `xfade`), alpha-channel video/image overlays (including VP9 `libvpx-vp9` alpha),
 * and mastered or clip audio mixing.
 */
export function buildCompositeFilterGraph(
  edit: ResolvedEdit,
  options: CompositeFilterGraphOptions,
): CompositeGraphResult {
  const inputArgs: string[] = [];
  const chains: string[] = [];
  const warnings: string[] = [];

  const anyTransition = edit.clips.some((c) => c.transitionIn !== undefined);
  const hardCutFallback = anyTransition && !options.hasXfade;

  // When falling back to hard cuts (bundled 2018 FFmpeg without xfade), trim each transition overlap
  // at the cut midpoint so total video duration stays identical to edit.durationS (locked to audio & overlays).
  const clipTrims = edit.clips.map((clip) => ({ inS: clip.inS, durationS: clip.durationS }));
  if (hardCutFallback) {
    warnings.push(
      'FFmpeg does not support the `xfade` filter (bundled 2018 build); fell back to duration-matched hard cuts. Install modern system FFmpeg for smooth transitions.',
    );
    for (let i = 1; i < edit.clips.length; i++) {
      const trans = edit.clips[i]!.transitionIn;
      if (!trans) continue;
      const half = roundSeconds(trans.durationS / 2, 4);
      const rest = roundSeconds(trans.durationS - half, 4);
      clipTrims[i - 1]!.durationS = Math.max(0.05, roundSeconds(clipTrims[i - 1]!.durationS - half, 4));
      clipTrims[i]!.inS = roundSeconds(clipTrims[i]!.inS + rest, 4);
      clipTrims[i]!.durationS = Math.max(0.05, roundSeconds(clipTrims[i]!.durationS - rest, 4));
    }
  }

  // 1. Base video clip inputs (0 .. N-1), normalized to identical CFR + exact integer frame counts + AVTB timebase
  //    so concat + xfade match MLT integer frame spans identically (zero +1f drift on 24/30fps repeating decimals).
  edit.clips.forEach((clip, idx) => {
    const trim = clipTrims[idx]!;
    const speed = clip.speed ?? 1;
    const isSlowOrFast = Math.abs(speed - 1) > 1e-4;
    const srcDur = roundSeconds(trim.durationS * speed, 4);
    const targetFrames = Math.max(1, Math.round(trim.durationS * edit.fps));
    const safeSrcDur = roundSeconds(srcDur + 0.5 / edit.fps, 4);
    if (clip.loop) {
      inputArgs.push('-stream_loop', '-1', '-i', clip.absSrc);
      const ptsStep = isSlowOrFast ? `setpts=(PTS-STARTPTS)/${speed}` : 'setpts=PTS-STARTPTS';
      chains.push(
        `[${idx}:v:0]trim=start=${trim.inS}:duration=${safeSrcDur},${ptsStep},fps=${edit.fps},trim=end_frame=${targetFrames},${fitFilter(edit.width, edit.height, clip.fit)},setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${idx}]`,
      );
    } else if (isSlowOrFast) {
      inputArgs.push('-ss', String(trim.inS), '-t', String(safeSrcDur), '-i', clip.absSrc);
      chains.push(
        `[${idx}:v:0]setpts=(PTS-STARTPTS)/${speed},fps=${edit.fps},trim=end_frame=${targetFrames},${fitFilter(edit.width, edit.height, clip.fit)},setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${idx}]`,
      );
    } else {
      inputArgs.push('-ss', String(trim.inS), '-t', String(safeSrcDur), '-i', clip.absSrc);
      chains.push(
        `[${idx}:v:0]fps=${edit.fps},trim=end_frame=${targetFrames},${fitFilter(edit.width, edit.height, clip.fit)},setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${idx}]`,
      );
    }
  });

  // 2. Join base clips via xfade (when transitions exist and supported) or concat.
  let basePad: string;

  if (edit.clips.length === 1) {
    basePad = '[v0]';
  } else if (hardCutFallback || !anyTransition) {
    const inputs = edit.clips.map((_, i) => `[v${i}]`).join('');
    chains.push(`${inputs}concat=n=${edit.clips.length}:v=1:a=0,settb=AVTB[vbase]`);
    basePad = '[vbase]';
  } else {
    let currentPad = '[v0]';
    let currentEndF = Math.max(1, Math.round(clipTrims[0]!.durationS * edit.fps));
    for (let i = 1; i < edit.clips.length; i++) {
      const clip = edit.clips[i]!;
      const clipF = Math.max(1, Math.round(clipTrims[i]!.durationS * edit.fps));
      const outPad = i === edit.clips.length - 1 ? '[vbase]' : `[vx${i}]`;
      if (clip.transitionIn) {
        const transF = Math.max(1, Math.round(clip.transitionIn.durationS * edit.fps));
        const offsetF = Math.max(0, currentEndF - transF);
        // Truncate (never round up) to 6 decimal places so xfade never slips past the exact integer frame boundary.
        const offset = Math.floor((offsetF * 1_000_000) / edit.fps) / 1_000_000;
        const dur = roundSeconds(transF / edit.fps, 6);
        const xtype = mapXfadeTransition(clip.transitionIn.type);
        chains.push(`${currentPad}[v${i}]xfade=transition=${xtype}:duration=${dur}:offset=${offset},settb=AVTB${outPad}`);
        currentEndF = offsetF + clipF;
      } else {
        chains.push(`${currentPad}[v${i}]concat=n=2:v=1:a=0,settb=AVTB${outPad}`);
        currentEndF += clipF;
      }
      currentPad = outPad;
    }
    basePad = '[vbase]';
  }

  // 3. Alpha-channel overlay inputs and composite chain.
  let nextInputIdx = edit.clips.length;
  let currentVideoPad = basePad;

  if (edit.overlays.length > 0) {
    // Preserve BT.709 matrix when expanding YUV base to RGBA so untagged HD footage does not shift BT.601 -> BT.709.
    chains.push(`${currentVideoPad}scale=in_color_matrix=bt709:out_color_matrix=bt709,format=rgba[vrgba0]`);
    currentVideoPad = '[vrgba0]';

    edit.overlays.forEach((overlay, idx) => {
      const inIdx = nextInputIdx++;
      const ovSpeed = overlay.kind === 'video' ? (overlay.speed ?? 1) : 1;
      const ovSpeedChanged = Math.abs(ovSpeed - 1) > 1e-4;
      const ovSrcDur = roundSeconds(overlay.durationS * ovSpeed, 4);
      if (overlay.kind === 'image') {
        inputArgs.push(
          '-f', 'image2',
          '-pattern_type', 'none',
          '-framerate', String(edit.fps),
          '-loop', '1',
          '-t', String(overlay.durationS),
          '-i', overlay.absSrc,
        );
      } else if (overlay.loop) {
        const decArgs = overlayDecoderArgs(options.overlayVideoCodecs?.[idx], overlay.absSrc);
        inputArgs.push(...decArgs, '-stream_loop', '-1', '-i', overlay.absSrc);
      } else {
        const decArgs = overlayDecoderArgs(options.overlayVideoCodecs?.[idx], overlay.absSrc);
        inputArgs.push(...decArgs, '-ss', String(overlay.inS), '-t', String(ovSrcDur), '-i', overlay.absSrc);
      }

      const ovTimingSteps: string[] = [];
      if (overlay.kind === 'video' && overlay.loop) {
        ovTimingSteps.push(`trim=start=${overlay.inS}:duration=${ovSrcDur}`);
        ovTimingSteps.push(ovSpeedChanged ? `setpts=(PTS-STARTPTS)/${ovSpeed}` : 'setpts=PTS-STARTPTS');
      } else if (overlay.kind === 'video' && ovSpeedChanged) {
        ovTimingSteps.push(`setpts=(PTS-STARTPTS)/${ovSpeed}`);
      }

      const colorMatrixStep =
        overlay.kind === 'video' ? ['scale=in_color_matrix=bt709:out_color_matrix=bt709'] : [];
      const geomStep = overlay.fit
        ? fitFilter(overlay.width ?? edit.width, overlay.height ?? edit.height, overlay.fit)
        : overlay.width !== undefined && overlay.height !== undefined
          ? `scale=${overlay.width}:${overlay.height}`
          : overlay.width !== undefined
            ? `scale=${overlay.width}:-2`
            : overlay.height !== undefined
              ? `scale=-2:${overlay.height}`
              : null;

      if (overlay.matte) {
        const matteIdx = nextInputIdx++;
        if (overlay.matte.kind === 'image') {
          inputArgs.push(
            '-f', 'image2',
            '-pattern_type', 'none',
            '-framerate', String(edit.fps),
            '-loop', '1',
            '-t', String(overlay.durationS),
            '-i', overlay.matte.absSrc,
          );
        } else {
          inputArgs.push(
            '-ss', String(overlay.matte.inS),
            '-t', String(overlay.durationS),
            '-i', overlay.matte.absSrc,
          );
        }

        const fgSteps: string[] = [...ovTimingSteps, `fps=${edit.fps}`, 'setsar=1', ...colorMatrixStep, 'format=rgba'];
        if (geomStep) fgSteps.push(geomStep);
        fgSteps.push('settb=AVTB', 'setpts=PTS-STARTPTS');
        chains.push(`[${inIdx}:v:0]${fgSteps.join(',')}[ovfg${idx}]`);

        const mattePreSteps: string[] = [`fps=${edit.fps}`, 'setsar=1'];
        if (overlay.fit) {
          mattePreSteps.push(fitFilter(overlay.width ?? edit.width, overlay.height ?? edit.height, overlay.fit));
        }
        mattePreSteps.push('settb=AVTB', 'setpts=PTS-STARTPTS');
        chains.push(`[${matteIdx}:v:0]${mattePreSteps.join(',')}[ovm_pre${idx}]`);
        chains.push(`[ovm_pre${idx}][ovfg${idx}]scale2ref=w=iw:h=ih[ovm_s${idx}][ovfg_s${idx}]`);

        const mattePostSteps = ['scale=out_range=pc', 'format=gray'];
        if (overlay.matte.invert) mattePostSteps.push('negate');
        mattePostSteps.push('settb=AVTB', 'setpts=PTS-STARTPTS');
        chains.push(`[ovm_s${idx}]${mattePostSteps.join(',')}[ovm${idx}]`);

        const opacityStep =
          overlay.opacity < 0.999 ? `,colorchannelmixer=aa=${roundSeconds(overlay.opacity, 4)}` : '';
        chains.push(
          `[ovfg_s${idx}][ovm${idx}]alphamerge${opacityStep},settb=AVTB,setpts=PTS-STARTPTS+${overlay.atS}/TB[ov${idx}]`,
        );
      } else {
        const ovSteps: string[] = [...ovTimingSteps, `fps=${edit.fps}`, 'setsar=1', ...colorMatrixStep, 'format=rgba'];
        if (geomStep) ovSteps.push(geomStep);
        if (overlay.opacity < 0.999) {
          ovSteps.push(`colorchannelmixer=aa=${roundSeconds(overlay.opacity, 4)}`);
        }
        ovSteps.push('settb=AVTB', `setpts=PTS-STARTPTS+${overlay.atS}/TB`);
        chains.push(`[${inIdx}:v:0]${ovSteps.join(',')}[ov${idx}]`);
      }

      const outPad = idx === edit.overlays.length - 1 ? '[vcomp_rgba]' : `[vrgba${idx + 1}]`;
      // Half-open [atS, endS) prevents double-drawing on back-to-back overlay cut boundaries (closed at final frame).
      const endOp = Math.abs(overlay.endS - edit.durationS) < 0.001 ? 'lte' : 'lt';
      // `format=rgb` preserves full RGBA compositing AND works on both bundled 2018 FFmpeg and modern FFmpeg.
      chains.push(
        `${currentVideoPad}[ov${idx}]overlay=x=${overlay.x}:y=${overlay.y}:enable='gte(t,${overlay.atS})*${endOp}(t,${overlay.endS})':eof_action=pass:shortest=0:format=rgb${outPad}`,
      );
      currentVideoPad = outPad;
    });

    chains.push(`${currentVideoPad}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]`);
    currentVideoPad = '[vout]';
  } else {
    chains.push(`${currentVideoPad}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]`);
    currentVideoPad = '[vout]';
  }

  // 4. Audio routing: mastered audio track OR concatenated/crossfaded clip audio.
  const applyLoudnorm = options.loudnormTargetLufs !== undefined;
  const rawAudioOutPad = applyLoudnorm ? '[aout_pre]' : '[aout]';
  let audioOutPad: string | null = null;
  if (edit.audio) {
    const audioIdx = nextInputIdx++;
    inputArgs.push('-ss', String(edit.audio.inS), '-t', String(edit.durationS), '-i', edit.audio.absSrc);
    const volStep = Math.abs(edit.audio.volume - 1) > 0.001 ? `,volume=${edit.audio.volume}` : '';
    chains.push(
      `[${audioIdx}:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo${volStep},apad,atrim=0:${edit.durationS},asetpts=PTS-STARTPTS${rawAudioOutPad}`,
    );
    audioOutPad = rawAudioOutPad;
  } else {
    const anyClipAudio = edit.clips.some((clip, idx) => !clip.muted && clip.volume > 0 && options.clipHasAudio[idx]);
    if (anyClipAudio) {
      edit.clips.forEach((clip, idx) => {
        const trimDur = clipTrims[idx]!.durationS;
        if (!clip.muted && clip.volume > 0 && options.clipHasAudio[idx]) {
          const speed = clip.speed ?? 1;
          const volStep = Math.abs(clip.volume - 1) > 0.001 ? `,volume=${clip.volume}` : '';
          const tempoChain = buildAtempoChain(speed);
          const tempoStep = tempoChain ? `,${tempoChain}` : '';
          const loopTrimStep = clip.loop ? `,atrim=start=${clipTrims[idx]!.inS}:duration=${roundSeconds(trimDur * speed, 4)},asetpts=PTS-STARTPTS` : '';
          chains.push(
            `[${idx}:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo${loopTrimStep}${tempoStep}${volStep},apad,atrim=0:${trimDur},asetpts=PTS-STARTPTS[a${idx}]`,
          );
        } else {
          chains.push(
            `anullsrc=r=48000:cl=stereo,atrim=0:${trimDur},asetpts=PTS-STARTPTS[a${idx}]`,
          );
        }
      });

      if (edit.clips.length === 1) {
        audioOutPad = '[a0]';
      } else if (anyTransition && !hardCutFallback) {
        let currentA = '[a0]';
        for (let i = 1; i < edit.clips.length; i++) {
          const clip = edit.clips[i]!;
          const outPad = i === edit.clips.length - 1 ? rawAudioOutPad : `[ax${i}]`;
          if (clip.transitionIn) {
            chains.push(`${currentA}[a${i}]acrossfade=d=${clip.transitionIn.durationS}:c1=tri:c2=tri${outPad}`);
          } else {
            chains.push(`${currentA}[a${i}]concat=n=2:v=0:a=1${outPad}`);
          }
          currentA = outPad;
        }
        audioOutPad = rawAudioOutPad;
      } else {
        const aInputs = edit.clips.map((_, i) => `[a${i}]`).join('');
        chains.push(`${aInputs}concat=n=${edit.clips.length}:v=0:a=1${rawAudioOutPad}`);
        audioOutPad = rawAudioOutPad;
      }
    }
  }

  if (audioOutPad !== null && options.loudnormTargetLufs !== undefined) {
    chains.push(
      `${audioOutPad}loudnorm=I=${options.loudnormTargetLufs}:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:${edit.durationS},asetpts=PTS-STARTPTS[aout]`,
    );
    audioOutPad = '[aout]';
  }

  return {
    inputArgs,
    filterComplex: chains.join(';'),
    videoOutPad: currentVideoPad,
    audioOutPad,
    warnings,
  };
}

function parseCrf(raw: string | undefined): number {
  if (raw === undefined) return 18;
  const trimmed = raw.trim();
  if (!trimmed) throw new BayaanError('--crf must be an integer between 0 and 51 (got empty value).');
  const val = Number(trimmed);
  if (!Number.isInteger(val) || val < 0 || val > 51) {
    throw new BayaanError(`--crf must be an integer between 0 and 51 (got ${raw}).`);
  }
  return val;
}

function parseEngine(raw: string | undefined): CompositeEngine {
  const normalized = (raw ?? 'auto').toLowerCase();
  if (normalized !== 'auto' && normalized !== 'ffmpeg' && normalized !== 'melt') {
    throw new BayaanError(`--engine must be "auto", "ffmpeg", or "melt" (got "${raw}").`);
  }
  return normalized;
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    const [ra, rb] = await Promise.all([realpath(a), realpath(b)]);
    if (ra === rb) return true;
    const [sa, sb] = await Promise.all([stat(ra), stat(rb)]);
    return sa.dev !== 0 && sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

async function assertInputsExistAndDistinct(edit: ResolvedEdit, outPath: string): Promise<void> {
  const allSources = [
    ...edit.clips.map((c) => ({ label: `clip "${c.id}"`, abs: c.absSrc, rel: c.src })),
    ...edit.overlays.map((o) => ({ label: `overlay "${o.id}"`, abs: o.absSrc, rel: o.src })),
    ...edit.overlays.flatMap((o) =>
      o.matte ? [{ label: `overlay "${o.id}" matte`, abs: o.matte.absSrc, rel: o.matte.src }] : [],
    ),
    ...(edit.audio ? [{ label: 'audio', abs: edit.audio.absSrc, rel: edit.audio.src }] : []),
  ];
  for (const item of allSources) {
    const info = await stat(item.abs).catch(() => null);
    if (!info?.isFile()) {
      throw new BayaanError(`Missing source media for ${item.label}: ${item.rel}`);
    }
    if (await isSameFile(item.abs, outPath)) {
      throw new BayaanError(`--out cannot overwrite input media (${item.rel}).`);
    }
  }
}

async function probeAudioOnly(ffprobePath: string, exec: ExecFn, filePath: string): Promise<{ duration: number; hasAudio: boolean }> {
  const res = await exec(ffprobePath, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_streams',
    '-show_format',
    filePath,
  ]);
  if (res.exitCode !== 0) {
    throw new BayaanError(`Could not probe audio file ${filePath}: ${res.stderr.trim()}`);
  }
  const parsed = JSON.parse(res.stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; duration?: string }>;
  };
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  const dur = Number(parsed.format?.duration ?? audioStream?.duration ?? 0);
  return { duration: Number.isFinite(dur) ? dur : 0, hasAudio: audioStream !== undefined };
}

/**
 * Composites `.bayaan/edit.json` into a finished MP4 using Tier 0 FFmpeg (default) or Tier 1 MLT (`melt`).
 */
export async function compositeEdit(
  options: CompositeOptions,
  overrides: Partial<CompositeDeps> = {},
): Promise<CompositeResult> {
  const deps: CompositeDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, engineDetect: {}, ...overrides };
  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? deps.cwd}`);
  }

  const editFile = options.edit ?? DEFAULT_EDIT_CONFIG;
  const requestedEngine = parseEngine(options.engine);
  const crf = parseCrf(options.crf);
  const loudnormTargetLufs = parseLoudnorm(options.loudnorm);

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

  let edit = await loadEditGraph(projectDir, editFile);
  await assertInputsExistAndDistinct(edit, outPath);

  const [ffmpeg, ffprobe] = await Promise.all([
    resolveFfmpeg({ exec: deps.exec, ...deps.resolve }),
    resolveFfprobe({ exec: deps.exec, ...deps.resolve }),
  ]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  // Probe clips, overlays, mattes, and optional master audio upfront to catch EOF overflows & detect VP9 alpha codecs.
  const [clipProbes, overlayProbes, matteProbes, audioProbe] = await Promise.all([
    Promise.all(edit.clips.map((clip) => probeMedia(tools, clip.absSrc))),
    Promise.all(
      edit.overlays.map((ov) => (ov.kind === 'video' ? probeMedia(tools, ov.absSrc) : Promise.resolve(null))),
    ),
    Promise.all(
      edit.overlays.map((ov) =>
        ov.matte && ov.matte.kind === 'video' ? probeMedia(tools, ov.matte.absSrc) : Promise.resolve(null),
      ),
    ),
    edit.audio ? probeAudioOnly(ffprobe.path, deps.exec, edit.audio.absSrc) : Promise.resolve(null),
  ]);

  let snappedCuts: SnappedCut[] | undefined;
  if (options.snapBeats !== undefined) {
    const snapped = await loadAndSnapEditBeats(edit, {
      beatsFile: options.snapBeats,
      tolerance: options.snapTolerance,
      projectDir,
      cwd: deps.cwd,
      clipSourceDurations: clipProbes.map((p) => p.duration),
      tools,
    });
    edit = snapped.edit;
    snappedCuts = snapped.snappedCuts;
  }

  const EOF_TOLERANCE_S = 0.05;
  edit.clips.forEach((clip, idx) => {
    const p = clipProbes[idx]!;
    if (clip.inS >= p.duration) {
      throw new BayaanError(`Clip "${clip.id}" (${clip.src}) inS (${clip.inS}s) is at or beyond source duration (${p.duration}s).`);
    }
    if (!clip.loop && clip.outS > p.duration + EOF_TOLERANCE_S) {
      throw new BayaanError(
        `Clip "${clip.id}" (${clip.src}) requests [${clip.inS}s, ${clip.outS}s], exceeding source duration (${p.duration}s).`,
      );
    }
  });
  edit.overlays.forEach((ov, idx) => {
    const p = overlayProbes[idx];
    if (p && ov.inS >= p.duration) {
      throw new BayaanError(`Overlay "${ov.id}" (${ov.src}) inS (${ov.inS}s) is at or beyond source duration (${p.duration}s).`);
    }
    const mp = matteProbes[idx];
    if (mp && ov.matte) {
      if (ov.matte.inS >= mp.duration) {
        throw new BayaanError(
          `Overlay "${ov.id}" matte (${ov.matte.src}) inS (${ov.matte.inS}s) is at or beyond matte duration (${mp.duration}s).`,
        );
      }
      if (ov.matte.inS + ov.durationS > mp.duration + EOF_TOLERANCE_S) {
        throw new BayaanError(
          `Overlay "${ov.id}" matte (${ov.matte.src}) requests [${ov.matte.inS}s, ${roundSeconds(ov.matte.inS + ov.durationS, 4)}s], exceeding matte duration (${mp.duration}s).`,
        );
      }
    }
  });
  if (edit.audio && audioProbe) {
    if (!audioProbe.hasAudio) {
      throw new BayaanError(`Master audio file "${edit.audio.src}" contains no audio stream.`);
    }
    if (edit.audio.inS >= audioProbe.duration) {
      throw new BayaanError(
        `Master audio "${edit.audio.src}" inS (${edit.audio.inS}s) is at or beyond audio duration (${audioProbe.duration}s).`,
      );
    }
  }

  const warnings: string[] = [];
  const hasAnyAudio =
    Boolean(edit.audio) ||
    edit.clips.some((clip, idx) => !clip.muted && clip.volume > 0 && (clipProbes[idx]?.audioStreams.length ?? 0) > 0);
  const nonce = randomBytes(6).toString('hex');
  const stagedOut = path.join(path.dirname(outPath), `.bayaan-composite-${process.pid}-${nonce}${outExt}`);

  if (requestedEngine === 'melt') {
    if (edit.clips.some((c) => c.loop) || edit.overlays.some((o) => o.loop)) {
      throw new BayaanError(
        'MLT (`--engine melt`) does not currently support `loop: true` on clips or overlays; use `--engine ffmpeg` (or `--engine auto`).',
      );
    }
    const melt = await detectMelt({ exec: deps.exec, ...deps.engineDetect });
    if (!melt.found || !melt.path) {
      const envHint = (deps.engineDetect.env?.BAYAAN_MELT ?? process.env.BAYAAN_MELT)?.trim();
      throw new MissingDependencyError(
        envHint
          ? `MLT (\`melt\`) could not be run from BAYAAN_MELT="${envHint}". Verify the path or use \`--engine ffmpeg\`.`
          : 'MLT (`melt`) was requested via --engine melt, but `melt` was not found on PATH or BAYAAN_MELT. Install MLT/Kdenlive or use `--engine ffmpeg`.',
      );
    }
    await mkdir(path.dirname(outPath), { recursive: true });
    const tempDir = await mkdtemp(path.join(tmpdir(), 'bayaan-melt-'));
    try {
      const mltPath = path.join(tempDir, 'edit.mlt');
      const profilePath = path.join(tempDir, 'bayaan.profile');
      await writeFile(mltPath, buildMltXml(edit, { relativePaths: false }), 'utf8');
      await writeFile(profilePath, buildMltProfile(edit), 'utf8');
      const meltArgs = [
        '-profile',
        profilePath,
        mltPath,
        '-consumer',
        'avformat',
        `target=${stagedOut}`,
        'vcodec=libx264',
        `crf=${crf}`,
        'pix_fmt=yuv420p',
        'colorspace=709',
        'color_primaries=bt709',
        'color_trc=bt709',
        ...(hasAnyAudio ? ['acodec=aac', 'ab=192k'] : ['an=1']),
        'movflags=+faststart',
      ];
      const res = await deps.exec(melt.path, meltArgs, {
        env: { QT_QPA_PLATFORM: process.env.QT_QPA_PLATFORM ?? 'offscreen' },
      });
      if (res.exitCode !== 0) {
        throw new BayaanError(`melt render failed (exit ${res.exitCode}):\n${res.stderr.trim() || res.stdout.trim()}`);
      }
      if (loudnormTargetLufs !== undefined) {
        if (hasAnyAudio) {
          const availableFilters = await listFilters(ffmpeg.path, deps.exec);
          if (!availableFilters.has('loudnorm')) {
            throw new BayaanError(
              'FFmpeg does not support the `loudnorm` filter required by --loudnorm. Install a modern system FFmpeg build.',
            );
          }
          const normalizedOut = path.join(
            path.dirname(outPath),
            `.bayaan-composite-ln-${process.pid}-${nonce}${outExt}`,
          );
          try {
            await runFfmpeg(
              tools,
              [
                '-i', stagedOut,
                '-map', '0:v:0',
                '-map', '0:a:0',
                '-c:v', 'copy',
                '-af', `loudnorm=I=${loudnormTargetLufs}:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:${edit.durationS},asetpts=PTS-STARTPTS`,
                '-c:a', 'aac',
                '-b:a', '192k',
                '-movflags', '+faststart',
                normalizedOut,
              ],
              'normalizing audio loudness (loudnorm)',
            );
            await rm(stagedOut, { force: true });
            await rename(normalizedOut, stagedOut);
          } catch (error) {
            await rm(normalizedOut, { force: true }).catch(() => undefined);
            throw error;
          }
        } else {
          warnings.push('--loudnorm was specified, but the composite has no audio stream; skipped loudness normalization.');
        }
      }
      await rename(stagedOut, outPath);
      const info = await probeMedia(tools, outPath);
      return compositeResultSchema.parse({
        ok: true,
        engine: 'melt',
        edit: displayPath(path.resolve(projectDir, editFile), deps.cwd),
        out: displayPath(outPath, deps.cwd),
        width: info.width,
        height: info.height,
        fps: info.fps,
        duration: info.duration,
        clips: edit.clips.length,
        overlays: edit.overlays.length,
        hasAudio: info.audioStreams.length > 0,
        ...(snappedCuts !== undefined ? { snappedCuts } : {}),
        ...(loudnormTargetLufs !== undefined && hasAnyAudio ? { loudnormTargetLufs } : {}),
        warnings,
      });
    } catch (error) {
      await rm(stagedOut, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Tier 0 FFmpeg native compositor (used for --engine auto and --engine ffmpeg).
  await mkdir(path.dirname(outPath), { recursive: true });
  try {
    const availableFilters = await listFilters(ffmpeg.path, deps.exec);
    if (loudnormTargetLufs !== undefined && hasAnyAudio && !availableFilters.has('loudnorm')) {
      throw new BayaanError(
        'FFmpeg does not support the `loudnorm` filter required by --loudnorm. Install a modern system FFmpeg build.',
      );
    }
    const graph = buildCompositeFilterGraph(edit, {
      hasXfade: availableFilters.has('xfade'),
      clipHasAudio: clipProbes.map((p) => p.audioStreams.length > 0),
      overlayVideoCodecs: overlayProbes.map((p) => p?.videoCodec ?? null),
      ...(loudnormTargetLufs !== undefined ? { loudnormTargetLufs } : {}),
    });
    warnings.push(...graph.warnings);
    if (loudnormTargetLufs !== undefined && !graph.audioOutPad) {
      warnings.push('--loudnorm was specified, but the composite has no audio stream; skipped loudness normalization.');
    }

    const args = [
      ...graph.inputArgs,
      '-filter_complex',
      graph.filterComplex,
      '-map',
      graph.videoOutPad,
      ...(graph.audioOutPad ? ['-map', graph.audioOutPad] : ['-an']),
      '-r',
      String(edit.fps),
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
      ...(graph.audioOutPad ? ['-c:a', 'aac', '-b:a', '192k'] : []),
      '-movflags',
      '+faststart',
      stagedOut,
    ];

    await runFfmpeg(tools, args, 'compositing edit graph');
    await rename(stagedOut, outPath);
    const info = await probeMedia(tools, outPath);
    return compositeResultSchema.parse({
      ok: true,
      engine: 'ffmpeg',
      edit: displayPath(path.resolve(projectDir, editFile), deps.cwd),
      out: displayPath(outPath, deps.cwd),
      width: info.width,
      height: info.height,
      fps: info.fps,
      duration: info.duration,
      clips: edit.clips.length,
      overlays: edit.overlays.length,
      hasAudio: info.audioStreams.length > 0,
      ...(snappedCuts !== undefined ? { snappedCuts } : {}),
      ...(loudnormTargetLufs !== undefined && graph.audioOutPad !== null ? { loudnormTargetLufs } : {}),
      warnings,
    });
  } catch (error) {
    await rm(stagedOut, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function runComposite(
  options: CompositeOptions,
  output: Output,
  overrides: Partial<CompositeDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const loggedExec: ExecFn = (file, args, opts) =>
    baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const result = await compositeEdit(options, { ...overrides, exec: loggedExec });
  output.result(result);
  output.info(
    `Composited ${result.clips} clip(s) + ${result.overlays} overlay(s) via ${result.engine} → ${result.out} ` +
      `(${result.width}x${result.height} @ ${result.fps} fps, ${result.duration}s)`,
  );
  for (const warning of result.warnings) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

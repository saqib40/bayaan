import { BayaanError } from '../errors.js';
import { frameFileName, roundSeconds } from '../media/time.js';
import { formatZoomSeconds } from '../zoom/range.js';

export const RENDER_MAX_FPS = 120;
/** Tolerance for `--to` slightly past the composition end and for float noise in frame index math. */
const EPSILON = 1e-6;

/** Composition metadata as reported by `remotion compositions`. */
export interface CompositionInfo {
  id: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}

export interface RenderRange {
  from: number;
  to: number;
  /** Sampling rate in frames per second. */
  fps: number;
}

export interface PlannedFrame {
  /** Zero-based sample index within the range. */
  index: number;
  /** Timestamp in seconds (millisecond precision) on the composition timeline. */
  timestamp: number;
  /** Composition frame shown at `timestamp`. */
  frame: number;
  /** Timestamp-based file name, identical to `bayaan analyze` frame names. */
  file: string;
}

/** Output directory name for a render range: `<from>-<to>@<fps>`, e.g. `1.000-2.000@10`. */
export function renderDirName({ from, to, fps }: RenderRange): string {
  return `${formatZoomSeconds(from)}-${formatZoomSeconds(to)}@${fps}`;
}

/**
 * Composition frame on screen at `seconds`: the last frame starting at or before it, matching how
 * `bayaan analyze` samples the reference (ffmpeg `fps=…:round=up`). Clamped to the composition.
 */
export function compositionFrameAt(seconds: number, composition: Pick<CompositionInfo, 'fps' | 'durationInFrames'>): number {
  const frame = Math.floor(seconds * composition.fps + EPSILON);
  return Math.min(Math.max(frame, 0), composition.durationInFrames - 1);
}

/** Checks what can be checked without the composition (cheap, before Remotion is invoked). */
export function checkRangeBounds({ from, to, fps }: Omit<RenderRange, 'fps'> & { fps?: number }): void {
  if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0 || fps > RENDER_MAX_FPS)) {
    throw new BayaanError(`--fps must be greater than 0 and at most ${RENDER_MAX_FPS} (got ${fps}).`);
  }
  if (from < 0) throw new BayaanError(`--from must be >= 0 (got ${from}).`);
  if (from >= to) throw new BayaanError(`--from (${from}) must be less than --to (${to}).`);
}

/** Validates a range against the composition; throws a usage error when it cannot be rendered. */
export function validateRenderRange(range: RenderRange, composition: CompositionInfo): void {
  checkRangeBounds(range);
  const { to } = range;
  const duration = composition.durationInFrames / composition.fps;
  if (to > duration + EPSILON) {
    throw new BayaanError(
      `--to (${to}) is beyond the end of composition "${composition.id}" (duration ${formatZoomSeconds(duration)}s, ` +
        `${composition.durationInFrames} frames @ ${composition.fps} fps).`,
    );
  }
}

/**
 * Samples `[from, to)` at `fps` and maps each sample timestamp to the composition frame shown at that time.
 * Several samples may map to the same frame when `fps` exceeds the composition fps.
 */
export function planRenderFrames(range: RenderRange, composition: CompositionInfo): PlannedFrame[] {
  validateRenderRange(range, composition);
  const count = Math.ceil(roundSeconds((range.to - range.from) * range.fps, 6));
  const frames: PlannedFrame[] = [];
  for (let index = 0; index < count; index++) {
    const timestamp = roundSeconds(range.from + index / range.fps);
    frames.push({ index, timestamp, frame: compositionFrameAt(timestamp, composition), file: frameFileName(timestamp) });
  }
  return frames;
}

/** Distinct composition frames to render, ascending. */
export function uniqueFrames(frames: readonly PlannedFrame[]): number[] {
  return [...new Set(frames.map((f) => f.frame))].sort((a, b) => a - b);
}

function bounds(frames: readonly number[]): [number, number] {
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (first === undefined || last === undefined) throw new RangeError('No frames to render.');
  return [first, last];
}

/**
 * Value for `remotion render --frames`: `a-b` when the frames are contiguous (or `a` for a single frame),
 * otherwise a comma-separated list so only the sampled frames are rendered.
 */
export function frameSelection(frames: readonly number[]): string {
  const [first, last] = bounds(frames);
  if (last - first + 1 === frames.length) return frameSpan(frames);
  return frames.join(',');
}

/** Contiguous `a-b` span covering all frames, for Remotion versions without comma-separated `--frames`. */
export function frameSpan(frames: readonly number[]): string {
  const [first, last] = bounds(frames);
  return first === last ? String(first) : `${first}-${last}`;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
const COMPOSITION_ROW = /^(\S+)\s+(\d+(?:\.\d+)?)\s+(\d+)x(\d+)\s+(\d+)(?:\s|$)/;

/** Parses the table printed by `remotion compositions` (`<id>  <fps>  <w>x<h>  <frames> (<s> sec)`). */
export function parseCompositions(stdout: string): CompositionInfo[] {
  const lines = stdout.replace(ANSI, '').split(/\r?\n/);
  const header = lines.findIndex((line) => /compositions are available/i.test(line));
  const compositions: CompositionInfo[] = [];
  for (const line of lines.slice(header + 1)) {
    const match = COMPOSITION_ROW.exec(line.trim());
    if (!match) continue;
    compositions.push({
      id: match[1] as string,
      fps: Number(match[2]),
      width: Number(match[3]),
      height: Number(match[4]),
      durationInFrames: Number(match[5]),
    });
  }
  return compositions;
}

/** Picks the requested composition, or the only one when no id is given. */
export function selectComposition(compositions: readonly CompositionInfo[], id: string | undefined): CompositionInfo {
  const ids = compositions.map((c) => c.id).join(', ');
  if (id !== undefined) {
    const found = compositions.find((c) => c.id === id);
    if (!found) throw new BayaanError(`Composition "${id}" not found. Available: ${ids || '(none)'}.`);
    return found;
  }
  const [only] = compositions;
  if (compositions.length === 1 && only) return only;
  if (compositions.length === 0) throw new BayaanError('The Remotion project registers no compositions.');
  throw new BayaanError(`The project has several compositions (${ids}); pass --composition <id>.`);
}

import { BayaanError } from '../errors.js';

export const ZOOM_DEFAULT_FPS = 30;
export const ZOOM_MIN_FPS = 1;
export const ZOOM_MAX_FPS = 120;
/** Above this many frames a zoom is still allowed but a warning is emitted. */
export const ZOOM_FRAME_WARN_THRESHOLD = 600;
/** Tolerance for `--to` slightly past the probed duration (container rounding). */
const DURATION_TOLERANCE_S = 0.001;

export interface ZoomRange {
  from: number;
  to: number;
  fps: number;
}

export interface ZoomRangeCheck {
  expectedFrames: number;
  warnings: string[];
}

/** Parses a numeric CLI option value strictly (no trailing garbage, no empty strings). */
export function parseZoomNumber(name: string, raw: string): number {
  const trimmed = raw.trim();
  const value = trimmed === '' ? Number.NaN : Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new BayaanError(`--${name} must be a number (got "${raw}").`);
  }
  return value;
}

/** Formats seconds with millisecond precision, e.g. 12 → "12.000". */
export function formatZoomSeconds(seconds: number): string {
  return seconds.toFixed(3);
}

/** Output directory name for a zoom range: `<from>-<to>@<fps>`, e.g. `12.000-13.500@30`. */
export function zoomDirName({ from, to, fps }: ZoomRange): string {
  return `${formatZoomSeconds(from)}-${formatZoomSeconds(to)}@${fps}`;
}

/** Timestamp of the zero-based frame `index` within a zoom range. */
export function zoomFrameTimestamp(range: ZoomRange, index: number): number {
  return range.from + index / range.fps;
}

/** Timestamp-based frame file name that sorts lexicographically, e.g. 12.033 → `00012.033.jpg`. */
export function zoomFrameFileName(timestamp: number): string {
  return `${formatZoomSeconds(timestamp).padStart(9, '0')}.jpg`;
}

/**
 * Validates a zoom request against the probed video duration.
 * Throws a usage error for invalid ranges; returns non-fatal warnings.
 */
export function validateZoomRange(range: ZoomRange, durationSeconds: number): ZoomRangeCheck {
  const { from, to, fps } = range;
  if (!Number.isFinite(fps) || fps < ZOOM_MIN_FPS || fps > ZOOM_MAX_FPS) {
    throw new BayaanError(`--fps must be between ${ZOOM_MIN_FPS} and ${ZOOM_MAX_FPS} (got ${fps}).`);
  }
  if (from < 0) {
    throw new BayaanError(`--from must be >= 0 (got ${from}).`);
  }
  if (from >= to) {
    throw new BayaanError(`--from (${from}) must be less than --to (${to}).`);
  }
  if (to > durationSeconds + DURATION_TOLERANCE_S) {
    throw new BayaanError(
      `--to (${to}) is beyond the end of the video (duration ${formatZoomSeconds(durationSeconds)}s).`,
    );
  }
  const expectedFrames = Math.round((to - from) * fps);
  if (expectedFrames < 2) {
    throw new BayaanError(
      `Range ${formatZoomSeconds(from)}-${formatZoomSeconds(to)} at ${fps} fps yields fewer than 2 frames; widen the range or raise --fps.`,
    );
  }
  const warnings: string[] = [];
  if (expectedFrames > ZOOM_FRAME_WARN_THRESHOLD) {
    warnings.push(
      `Range ${formatZoomSeconds(from)}-${formatZoomSeconds(to)} at ${fps} fps extracts ~${expectedFrames} frames ` +
        `(> ${ZOOM_FRAME_WARN_THRESHOLD}); consider a narrower range or lower --fps.`,
    );
  }
  return { expectedFrames, warnings };
}

/** Near-square tile grid for `count` thumbnails. */
export function zoomGrid(count: number): { cols: number; rows: number } {
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  return { cols, rows: Math.max(1, Math.ceil(count / cols)) };
}

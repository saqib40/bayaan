import { roundSeconds } from '../media/time.js';

/** Detections closer than this to the previous kept cut are treated as the same cut (e.g. a 2-frame transition). */
export const CUT_MERGE_GAP = 0.1;
/** A render cut farther than this from a reference cut is not considered the same cut. */
export const CUT_MATCH_TOLERANCE = 0.75;
/** Offsets up to this are frame-rounding noise and carry no penalty. */
export const CUT_OFFSET_DEADZONE = 0.04;
/** Offset at which a matched cut is penalized as heavily as a missing one. */
export const CUT_FULL_PENALTY_OFFSET = 0.5;

export type CutStatus = 'matched' | 'missing' | 'extra';

export interface CutEvent {
  status: CutStatus;
  /** Cut time in the reference (null for an extra render cut). */
  ref: number | null;
  /** Cut time in the render (null for a reference cut missing from the render). */
  render: number | null;
  /** `render - ref` in seconds (positive: render cut is late); null unless matched. */
  offset: number | null;
  /** 0 (perfect) .. 1 (missing, extra or offset ≥ {@link CUT_FULL_PENALTY_OFFSET}). */
  penalty: number;
}

/** One decoded frame with its ffmpeg scene score (0–1, change from the previous frame). */
export interface SceneFrame {
  time: number;
  score: number;
}

/** A cut candidate: a frame whose scene score reaches {@link WEAK_CUT_SCORE}. */
export interface DetectedCut {
  time: number;
  /** Raw ffmpeg scene score. */
  score: number;
  /** Score above the local baseline (median of neighbouring non-repeated frames). */
  prominence: number;
}

/** Prominence at or above which a candidate is a cut on its own (same scale as `bayaan analyze`'s threshold). */
export const STRONG_CUT_SCORE = 0.3;
/** Weaker candidates only confirm a strong cut in the other video (hysteresis against threshold jitter). */
export const WEAK_CUT_SCORE = 0.15;
/** Alignment cost of pairing a strong cut with a weak candidate (an unpaired strong cut costs 1). */
const WEAK_PAIR_COST = 0.5;
/** Non-repeated neighbouring frames on each side used as the local baseline of the scene score. */
const BASELINE_RADIUS = 4;
/** Scene score of a frame that repeats the previous one. */
const DUPLICATE_FRAME_SCORE = 0.01;
/** A sustained still separates shots; short runs of repeats can be frame-rate conversion. */
const STATIC_HOLD_SECONDS = 0.25;

/**
 * Cut candidates from per-frame scene scores. A candidate is strong only when it stands out from its
 * neighbourhood (`prominence = score - median(neighbours)`), so fast continuous motion (zooms, whip pans), which
 * keeps the scene score high on every frame, is not mistaken for a run of cuts.
 */
export function detectCuts(frames: readonly SceneFrame[], minScore = WEAK_CUT_SCORE): DetectedCut[] {
  const cuts: DetectedCut[] = [];
  for (const [i, frame] of frames.entries()) {
    if (frame.score < minScore) continue;
    const neighbours: number[] = [];
    for (const step of [-1, 1]) {
      // Skip brief duplicates, but never use a cut across a long hold as the local motion baseline.
      let holdStart: number | undefined;
      for (let j = i + step, taken = 0; j >= 0 && j < frames.length && taken < BASELINE_RADIUS; j += step) {
        const { time, score } = frames[j]!;
        if (score <= DUPLICATE_FRAME_SCORE) {
          holdStart ??= time;
          if (Math.abs(time - holdStart) >= STATIC_HOLD_SECONDS - 1e-9) break;
          continue;
        }
        holdStart = undefined;
        neighbours.push(score);
        taken += 1;
      }
    }
    neighbours.sort((a, b) => a - b);
    const baseline = neighbours.length === 0 ? 0 : (neighbours[Math.floor((neighbours.length - 1) / 2)] as number);
    cuts.push({ time: frame.time, score: frame.score, prominence: roundSeconds(Math.max(0, frame.score - baseline), 3) });
  }
  return cuts;
}

/**
 * Sorts candidates and merges those within `gap` seconds of the previously kept one (e.g. a 2-frame transition),
 * keeping the most prominent.
 */
export function mergeCuts(cuts: readonly DetectedCut[], gap = CUT_MERGE_GAP): DetectedCut[] {
  const kept: DetectedCut[] = [];
  for (const cut of [...cuts].sort((a, b) => a.time - b.time)) {
    const last = kept.at(-1);
    if (!last || cut.time - last.time > gap + 1e-9) kept.push({ ...cut });
    else if (cut.prominence > last.prominence) Object.assign(last, cut);
  }
  return kept;
}

export function cutPenalty(offset: number | null): number {
  if (offset === null) return 1;
  const excess = Math.abs(offset) - CUT_OFFSET_DEADZONE;
  if (excess <= 0) return 0;
  return Math.min(1, roundSeconds(excess / (CUT_FULL_PENALTY_OFFSET - CUT_OFFSET_DEADZONE), 3));
}

/**
 * Aligns reference and render cuts in order (dynamic programming, like a sequence alignment). Pairing two
 * candidates within `tolerance` costs the offset penalty (plus a surcharge when one side is weak); leaving a strong cut unpaired costs 1 (`missing` in the
 * reference, `extra` in the render). A pair needs at least one strong cut, and unpaired weak candidates cost
 * nothing, so a weak detection only ever confirms a strong cut in the other video. Unlike greedy nearest-neighbour
 * matching this keeps a whole run of cuts that are uniformly late paired with their counterparts.
 */
export function matchCuts(
  ref: readonly DetectedCut[],
  render: readonly DetectedCut[],
  options: { tolerance?: number; strong?: number } = {},
): CutEvent[] {
  const tolerance = options.tolerance ?? CUT_MATCH_TOLERANCE;
  const strong = options.strong ?? STRONG_CUT_SCORE;
  const isStrong = (cut: DetectedCut) => cut.prominence >= strong - 1e-9;
  const skip = (cut: DetectedCut) => (isStrong(cut) ? 1 : 0);
  const pairCost = (r: DetectedCut, n: DetectedCut): number | null => {
    const delta = Math.abs(n.time - r.time);
    if (delta > tolerance + 1e-9 || (!isStrong(r) && !isStrong(n))) return null;
    // A weak confirmation is less credible than a strong counterpart, so a run of uniformly late strong cuts stays
    // paired with each other rather than with coincidental weak detections. The |offset| term breaks ties.
    const confirmation = isStrong(r) && isStrong(n) ? 0 : WEAK_PAIR_COST;
    return cutPenalty(n.time - r.time) + confirmation + 0.01 * delta;
  };

  const n = ref.length;
  const m = render.length;
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const move: ('ref' | 'render' | 'pair')[][] = Array.from({ length: n + 1 }, () => new Array<'ref' | 'render' | 'pair'>(m + 1).fill('pair'));
  for (let i = 0; i <= n; i += 1) {
    for (let j = 0; j <= m; j += 1) {
      if (i === 0 && j === 0) continue;
      let best = Number.POSITIVE_INFINITY;
      if (i > 0) {
        best = (cost[i - 1]?.[j] as number) + skip(ref[i - 1] as DetectedCut);
        (move[i] as string[])[j] = 'ref';
      }
      if (j > 0) {
        const value = (cost[i]?.[j - 1] as number) + skip(render[j - 1] as DetectedCut);
        if (value < best) {
          best = value;
          (move[i] as string[])[j] = 'render';
        }
      }
      if (i > 0 && j > 0) {
        const pair = pairCost(ref[i - 1] as DetectedCut, render[j - 1] as DetectedCut);
        if (pair !== null && (cost[i - 1]?.[j - 1] as number) + pair < best) {
          best = (cost[i - 1]?.[j - 1] as number) + pair;
          (move[i] as string[])[j] = 'pair';
        }
      }
      (cost[i] as number[])[j] = best;
    }
  }

  const events: CutEvent[] = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const step = move[i]?.[j];
    if (step === 'pair') {
      const r = ref[i - 1] as DetectedCut;
      const c = render[j - 1] as DetectedCut;
      const offset = roundSeconds(c.time - r.time);
      events.push({ status: 'matched', ref: r.time, render: c.time, offset, penalty: cutPenalty(offset) });
      i -= 1;
      j -= 1;
    } else if (step === 'ref') {
      const r = ref[i - 1] as DetectedCut;
      if (isStrong(r)) events.push({ status: 'missing', ref: r.time, render: null, offset: null, penalty: 1 });
      i -= 1;
    } else {
      const c = render[j - 1] as DetectedCut;
      if (isStrong(c)) events.push({ status: 'extra', ref: null, render: c.time, offset: null, penalty: 1 });
      j -= 1;
    }
  }
  return events.reverse().sort((a, b) => (a.ref ?? a.render ?? 0) - (b.ref ?? b.render ?? 0));
}

/** Earliest and latest time an event touches (both cut times when matched). */
export function cutEventSpan(event: CutEvent): { start: number; end: number } {
  const times = [event.ref, event.render].filter((t): t is number => t !== null);
  return { start: Math.min(...times), end: Math.max(...times) };
}

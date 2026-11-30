import { roundSeconds } from '../media/time.js';
import { cutEventSpan, type CutEvent } from './cuts.js';
import { colourDistance, type SignalSeries } from './signals.js';

export type ComponentName = 'cuts' | 'motion' | 'luma' | 'palette' | 'ssim';
export type DriftWeights = Record<ComponentName, number>;

/**
 * Weights of the drift score (sum 1). Structural signals dominate: recreations intentionally differ in content,
 * so SSIM is only a weak secondary signal. Calibrated in docs/calibration.md.
 */
export const DEFAULT_WEIGHTS: DriftWeights = { cuts: 0.4, motion: 0.4, luma: 0.1, palette: 0.05, ssim: 0.05 };

/** `bayaan diff` exits 3 when the range score is above this. Calibrated in docs/calibration.md. */
export const DEFAULT_DIFF_THRESHOLD = 0.3;
/** `bayaan check` exits 3 when any window scores above this. Calibrated in docs/calibration.md. */
export const DEFAULT_CHECK_THRESHOLD = 0.35;

/** Motion energy (0–255 per signal frame) below this is treated as "no motion" for ratio-based hints. */
export const ENERGY_NOISE = 1.5;
/** Mean energy floor used when normalizing the motion delta, so two near-static ranges do not look different. */
export const ENERGY_FLOOR = 1;
/** Curves whose standard deviation is below these have no rhythm to correlate. */
const LOG_ENERGY_MIN_STD = 0.2;
const LUMA_MIN_STD = 2;
const LUMA_CHANGE_MIN_STD = 1;
const COLOUR_CHANGE_MIN_STD = 0.01;

export interface Signals {
  from: number;
  to: number;
  /** Sample rate of the series. */
  fps: number;
  /** Start time of each sample. */
  times: number[];
  ref: SignalSeries;
  render: SignalSeries;
  /** Per-sample SSIM between reference and render (null when unmeasured). */
  ssim: (number | null)[];
  /** Cut events across the whole compared range (and its scan padding). */
  cuts: CutEvent[];
}

export interface MotionStats {
  score: number;
  /** Pearson correlation of the log-energy curves; null when either is too flat to correlate. */
  correlation: number | null;
  meanAbsDelta: number;
  refMean: number;
  renderMean: number;
}

export interface LumaStats {
  score: number;
  /** Correlation of the luma levels (null when either is flat). */
  correlation: number | null;
  /** Correlation of the per-sample luma change magnitudes, i.e. whether brightness changes happen together. */
  changeCorrelation: number | null;
  /** Informational: absolute brightness differs by design in a brand recreation, so it is not scored. */
  meanAbsDelta: number;
  refMean: number;
  renderMean: number;
}

export interface PaletteStats {
  score: number;
  /** Correlation of the per-sample dominant-colour change magnitudes (palette rhythm). */
  changeCorrelation: number | null;
  /** Informational: mean dominant-colour distance (0–1) between reference and render. */
  meanDistance: number;
}

export interface WindowScore {
  from: number;
  to: number;
  score: number;
  /** Component with the largest weighted contribution. */
  main: ComponentName;
  components: {
    cuts: { score: number; matched: number; missing: number; extra: number; maxAbsOffset: number | null };
    motion: MotionStats;
    luma: LumaStats;
    palette: PaletteStats;
    ssim: { score: number; mean: number | null; min: number | null };
  };
}

const r3 = (value: number) => roundSeconds(value, 3);
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

function std(values: readonly number[]): number {
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

/** Pearson correlation; null for fewer than 3 points or when either curve is flatter than `minStd`. */
export function pearson(a: readonly number[], b: readonly number[], minStd = 1e-9): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 3) return null;
  const x = a.slice(0, n);
  const y = b.slice(0, n);
  const sx = std(x);
  const sy = std(y);
  if (sx < minStd || sy < minStd) return null;
  const mx = mean(x);
  const my = mean(y);
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += ((x[i] as number) - mx) * ((y[i] as number) - my);
  return Math.max(-1, Math.min(1, sum / n / (sx * sy)));
}

/**
 * Rhythm penalty of two curves: (1 - r) / 2, i.e. 0 when perfectly correlated and 1 when anti-correlated. Two flat
 * curves agree (0); exactly one flat curve is treated as uncorrelated (0.5).
 */
export function rhythmPenalty(a: readonly number[], b: readonly number[], minStd: number): { penalty: number; correlation: number | null } {
  const correlation = pearson(a, b, minStd);
  if (correlation !== null) return { penalty: (1 - correlation) / 2, correlation };
  if (Math.min(a.length, b.length) < 3) return { penalty: 0, correlation: null };
  const flatA = std(a) < minStd;
  const flatB = std(b) < minStd;
  return { penalty: flatA === flatB ? 0 : 0.5, correlation: null };
}

const logEnergy = (energy: number) => Math.log2(1 + energy);
const maybe = (value: number | null) => (value === null ? null : r3(value));

/** Time span `[from, to)` covered by samples `[start, end)`. */
export function sampleSpan(signals: Pick<Signals, 'times' | 'fps' | 'to'>, start: number, end: number): { from: number; to: number } {
  const from = signals.times[start] ?? signals.to;
  const last = signals.times[end - 1];
  return { from, to: last === undefined ? from : r3(Math.min(signals.to, last + 1 / signals.fps)) };
}

/** Cut events touching `[from, to)`. */
export function cutsIn(cuts: readonly CutEvent[], from: number, to: number): CutEvent[] {
  return cuts.filter((event) => {
    const span = cutEventSpan(event);
    return span.start < to && span.end >= from;
  });
}

/** Scores samples `[start, end)` into a 0..1 drift score (higher = more drift). */
export function scoreWindow(signals: Signals, start: number, end: number, weights: DriftWeights = DEFAULT_WEIGHTS): WindowScore {
  const { from, to } = sampleSpan(signals, start, end);
  const indices = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);

  const events = cutsIn(signals.cuts, from, to);
  const offsets = events.filter((e) => e.offset !== null).map((e) => Math.abs(e.offset as number));
  const cuts = {
    score: r3(events.length === 0 ? 0 : mean(events.map((e) => e.penalty))),
    matched: events.filter((e) => e.status === 'matched').length,
    missing: events.filter((e) => e.status === 'missing').length,
    extra: events.filter((e) => e.status === 'extra').length,
    maxAbsOffset: offsets.length === 0 ? null : r3(Math.max(...offsets)),
  };

  const energyIdx = indices.filter((i) => signals.ref.energy[i] != null && signals.render.energy[i] != null);
  const energyRef = energyIdx.map((i) => signals.ref.energy[i] as number);
  const energyRender = energyIdx.map((i) => signals.render.energy[i] as number);
  const energyDelta = mean(energyRef.map((v, k) => Math.abs(v - (energyRender[k] as number))));
  // Scored on log energy: moving vs still matters, 5 vs 25 (different footage, same rhythm) much less.
  const logRef = energyRef.map(logEnergy);
  const logRender = energyRender.map(logEnergy);
  const logDelta = mean(logRef.map((v, k) => Math.abs(v - (logRender[k] as number))));
  const energyRhythm = rhythmPenalty(logRef, logRender, LOG_ENERGY_MIN_STD);
  const motion: MotionStats = {
    score: r3(clamp01(0.6 * clamp01(logDelta / Math.max(mean(logRef), mean(logRender), logEnergy(ENERGY_FLOOR))) + 0.4 * energyRhythm.penalty)),
    correlation: maybe(energyRhythm.correlation),
    meanAbsDelta: r3(energyDelta),
    refMean: r3(mean(energyRef)),
    renderMean: r3(mean(energyRender)),
  };

  const changeIdx = indices.filter((i) => i > 0);
  const change = (values: readonly number[]) => changeIdx.map((i) => Math.abs((values[i] as number) - (values[i - 1] as number)));
  const lumaRef = indices.map((i) => signals.ref.luma[i] as number);
  const lumaRender = indices.map((i) => signals.render.luma[i] as number);
  const lumaLevel = rhythmPenalty(lumaRef, lumaRender, LUMA_MIN_STD);
  const lumaChange = rhythmPenalty(change(signals.ref.luma), change(signals.render.luma), LUMA_CHANGE_MIN_STD);
  const luma: LumaStats = {
    score: r3(clamp01(0.5 * lumaLevel.penalty + 0.5 * lumaChange.penalty)),
    correlation: maybe(lumaLevel.correlation),
    changeCorrelation: maybe(lumaChange.correlation),
    meanAbsDelta: r3(mean(lumaRef.map((v, k) => Math.abs(v - (lumaRender[k] as number))))),
    refMean: r3(mean(lumaRef)),
    renderMean: r3(mean(lumaRender)),
  };

  const colourChange = (colours: readonly string[]) => changeIdx.map((i) => colourDistance(colours[i] as string, colours[i - 1] as string));
  const paletteRhythm = rhythmPenalty(colourChange(signals.ref.colour), colourChange(signals.render.colour), COLOUR_CHANGE_MIN_STD);
  const palette: PaletteStats = {
    score: r3(paletteRhythm.penalty),
    changeCorrelation: maybe(paletteRhythm.correlation),
    meanDistance: r3(mean(indices.map((i) => colourDistance(signals.ref.colour[i] as string, signals.render.colour[i] as string)))),
  };

  const ssimValues = indices.map((i) => signals.ssim[i]).filter((v): v is number => v !== null && v !== undefined);
  const ssimMean = ssimValues.length === 0 ? null : mean(ssimValues);
  const ssim = {
    score: r3(ssimMean === null ? 0 : clamp01(1 - ssimMean)),
    mean: ssimMean === null ? null : r3(ssimMean),
    min: ssimValues.length === 0 ? null : r3(Math.min(...ssimValues)),
  };

  const components = { cuts, motion, luma, palette, ssim };
  const contributions = (Object.keys(weights) as ComponentName[]).map((name) => [name, weights[name] * components[name].score] as const);
  const score = r3(clamp01(contributions.reduce((sum, [, value]) => sum + value, 0)));
  const main = contributions.reduce((best, item) => (item[1] > best[1] ? item : best))[0];
  return { from, to, score, main, components };
}

/** A scored window with its sample indices `[start, end)`. */
export type RankedWindow = WindowScore & { start: number; end: number };

/** Sliding windows of `size` samples every `step` samples; the last window is aligned to the end. */
export function slidingWindows(count: number, size: number, step: number): [number, number][] {
  if (count <= 0) return [];
  if (count <= size) return [[0, count]];
  const windows: [number, number][] = [];
  for (let start = 0; start + size <= count; start += Math.max(1, step)) windows.push([start, start + size]);
  const last = windows.at(-1);
  if (last && last[1] < count) windows.push([count - size, count]);
  return windows;
}

/** Scores every window and sorts by drift (worst first; earlier first on ties). */
export function rankWindows(signals: Signals, windows: readonly [number, number][], weights: DriftWeights = DEFAULT_WEIGHTS): RankedWindow[] {
  return windows
    .map(([start, end]) => ({ ...scoreWindow(signals, start, end, weights), start, end }))
    .sort((a, b) => b.score - a.score || a.from - b.from);
}

/** Drops windows overlapping a better-ranked one, so the top of the list names distinct ranges. */
export function distinctWindows<T extends WindowScore>(ranked: readonly T[]): T[] {
  const kept: T[] = [];
  for (const window of ranked) {
    if (!kept.some((k) => window.from < k.to && k.from < window.to)) kept.push(window);
  }
  return kept;
}

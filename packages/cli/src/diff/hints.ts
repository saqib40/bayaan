import { roundSeconds } from '../media/time.js';
import { cutEventSpan, type CutEvent } from './cuts.js';
import { ENERGY_NOISE, cutsIn, sampleSpan, type Signals } from './metrics.js';
import { colourDistance } from './signals.js';

export type HintKind = 'cut' | 'motion' | 'luma' | 'palette';

export interface Hint {
  kind: HintKind;
  from: number;
  to: number;
  /** 0..1, used to rank hints. */
  severity: number;
  message: string;
}

/** Render energy below this fraction of the reference (or above its inverse) is "much less/more motion". */
export const MOTION_RATIO = 0.5;
/** Mean luma delta (0–255) above which a run is reported as darker/brighter. */
export const LUMA_HINT_DELTA = 30;
/** Dominant-colour distance (0–1) above which a run is reported as a colour mismatch. */
export const PALETTE_HINT_DISTANCE = 0.3;
/** Energy buckets this close to a cut hold the cut's own spike and are excluded from motion hints. */
const CUT_GUARD = 0.05;
const MIN_RUN_SECONDS = 0.2;
/** Brightness/colour differ by design in a brand recreation, so these hints rank below timing and motion. */
const CONTENT_HINT_WEIGHT = 0.5;

const s = (seconds: number) => `${seconds.toFixed(2)}s`;
const r2 = (value: number) => Math.round(value * 100) / 100;

function cutHint(event: CutEvent): Hint | null {
  if (event.penalty <= 0) return null;
  const { start, end } = cutEventSpan(event);
  if (event.status === 'missing') {
    return {
      kind: 'cut',
      from: start,
      to: end,
      severity: 1,
      message: `Reference cut at ${s(event.ref as number)} has no matching cut in the render — add the cut or check the scene durations before it.`,
    };
  }
  if (event.status === 'extra') {
    return {
      kind: 'cut',
      from: start,
      to: end,
      severity: 1,
      message: `Render has an extra cut at ${s(event.render as number)} that the reference does not have — check for a split scene or an early/late scene boundary.`,
    };
  }
  const offset = event.offset as number;
  return {
    kind: 'cut',
    from: start,
    to: end,
    severity: event.penalty,
    message:
      `Cut at ${s(event.ref as number)} in reference is ${Math.abs(offset).toFixed(2)}s ${offset > 0 ? 'late' : 'early'} in render ` +
      `(render cut at ${s(event.render as number)}) — ${offset > 0 ? 'shorten' : 'lengthen'} the scene before it by ${Math.abs(offset).toFixed(2)}s.`,
  };
}

/** Maximal runs of consecutive indices in `[start, end)` satisfying `test`, at least `minLength` long. */
export function findRuns(start: number, end: number, minLength: number, test: (index: number) => boolean): [number, number][] {
  const runs: [number, number][] = [];
  let runStart: number | null = null;
  for (let i = start; i <= end; i += 1) {
    if (i < end && test(i)) {
      runStart ??= i;
    } else if (runStart !== null) {
      if (i - runStart >= minLength) runs.push([runStart, i]);
      runStart = null;
    }
  }
  return runs;
}

/** Concrete, ranked repair hints for samples `[start, end)`. */
export function findHints(signals: Signals, start: number, end: number, limit = 8): Hint[] {
  const { from, to } = sampleSpan(signals, start, end);
  const hints: Hint[] = cutsIn(signals.cuts, from, to)
    .map(cutHint)
    .filter((hint): hint is Hint => hint !== null);

  const minLength = Math.max(2, Math.ceil(MIN_RUN_SECONDS * signals.fps - 1e-9));
  const period = 1 / signals.fps;
  const cutTimes = signals.cuts.flatMap((e) => [e.ref, e.render]).filter((t): t is number => t !== null);
  const nearCut = (i: number) => {
    const t = signals.times[i] as number;
    return cutTimes.some((c) => c >= t - CUT_GUARD && c < t + period + CUT_GUARD);
  };
  const energy = (i: number) => ({ ref: signals.ref.energy[i] ?? null, render: signals.render.energy[i] ?? null });
  const runSpan = ([a, b]: [number, number]) => sampleSpan(signals, a, b);
  const runMean = ([a, b]: [number, number], pick: (i: number) => number) => {
    let sum = 0;
    for (let i = a; i < b; i += 1) sum += pick(i);
    return sum / (b - a);
  };
  const weightFor = (span: { from: number; to: number }) => Math.min(1, (span.to - span.from) / 0.5);

  const lessMotion = findRuns(start, end, minLength, (i) => {
    const e = energy(i);
    return !nearCut(i) && e.ref !== null && e.render !== null && e.ref >= ENERGY_NOISE && e.render < MOTION_RATIO * e.ref;
  });
  const moreMotion = findRuns(start, end, minLength, (i) => {
    const e = energy(i);
    return !nearCut(i) && e.ref !== null && e.render !== null && e.render >= ENERGY_NOISE && e.render * MOTION_RATIO > e.ref;
  });
  for (const [runs, less] of [[lessMotion, true], [moreMotion, false]] as const) {
    for (const run of runs) {
      const span = runSpan(run);
      const ref = runMean(run, (i) => signals.ref.energy[i] ?? 0);
      const render = runMean(run, (i) => signals.render.energy[i] ?? 0);
      hints.push({
        kind: 'motion',
        ...span,
        severity: roundSeconds((Math.abs(ref - render) / Math.max(ref, render, ENERGY_NOISE)) * weightFor(span), 3),
        message: less
          ? `Render has much less motion ${s(span.from)}–${s(span.to)} (reference energy ${r2(ref)} vs render ${r2(render)}) — check easing/duration, a frozen element or an animation that ends too early.`
          : `Render has much more motion ${s(span.from)}–${s(span.to)} (reference energy ${r2(ref)} vs render ${r2(render)}) — check for an extra animation, jitter or a transition that runs too fast.`,
      });
    }
  }

  for (const run of findRuns(start, end, minLength, (i) => Math.abs((signals.ref.luma[i] ?? 0) - (signals.render.luma[i] ?? 0)) > LUMA_HINT_DELTA)) {
    const span = runSpan(run);
    const ref = runMean(run, (i) => signals.ref.luma[i] ?? 0);
    const render = runMean(run, (i) => signals.render.luma[i] ?? 0);
    hints.push({
      kind: 'luma',
      ...span,
      severity: roundSeconds(CONTENT_HINT_WEIGHT * Math.min(1, Math.abs(ref - render) / 96) * weightFor(span), 3),
      message: `Render is ${render < ref ? 'darker' : 'brighter'} ${s(span.from)}–${s(span.to)} (mean luma ${r2(ref)} vs ${r2(render)}) — check background/overlay colours, opacity or a fade.`,
    });
  }

  const distance = (i: number) => colourDistance(signals.ref.colour[i] as string, signals.render.colour[i] as string);
  for (const run of findRuns(start, end, minLength, (i) => distance(i) > PALETTE_HINT_DISTANCE)) {
    const span = runSpan(run);
    const mid = Math.floor((run[0] + run[1] - 1) / 2);
    hints.push({
      kind: 'palette',
      ...span,
      severity: roundSeconds(CONTENT_HINT_WEIGHT * Math.min(1, runMean(run, distance)) * weightFor(span), 3),
      message: `Dominant colour differs ${s(span.from)}–${s(span.to)} (reference ${signals.ref.colour[mid]} vs render ${signals.render.colour[mid]}) — check the scene background or palette.`,
    });
  }

  return hints.sort((a, b) => b.severity - a.severity || a.from - b.from).slice(0, limit);
}

import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import type { Output } from '../output.js';
import { displayPath, workspaceRoot } from '../workspace.js';
import { parseZoomNumber } from '../zoom/range.js';
import { focusRange, measure, nextCommands, prepareSources, workspaceFor, type CompareDeps, type SourceOptions } from '../diff/compare.js';
import type { CutEvent } from '../diff/cuts.js';
import { findHints, type Hint } from '../diff/hints.js';
import {
  DEFAULT_CHECK_THRESHOLD,
  DEFAULT_WEIGHTS,
  distinctWindows,
  rankWindows,
  scoreWindow,
  slidingWindows,
  type DriftWeights,
  type RankedWindow,
  type WindowScore,
} from '../diff/metrics.js';
import { renderCheckReport } from '../diff/report.js';
import { DEFAULT_DIFF_FPS, parseFps, parseThreshold, seriesRows, type SeriesRow } from './diff.js';

export const DEFAULT_CHECK_WINDOW = 2;
export const DEFAULT_CHECK_FPS = 4;
export const DEFAULT_CHECK_TOP = 5;
const MAX_CHECK_FPS = 30;

export interface CheckOptions extends SourceOptions {
  window?: string;
  fps?: string;
  threshold?: string;
  top?: string;
}

export type CheckWindow = RankedWindow & { hints: Hint[]; next: string[] };

export interface CheckMetrics {
  version: 1;
  command: 'check';
  range: { from: number; to: number };
  fps: number;
  window: number;
  step: number;
  threshold: number;
  weights: DriftWeights;
  /** Highest window score. */
  score: number;
  drift: boolean;
  overThreshold: number;
  reference: { name: string | null; video: string; duration: number };
  render: { kind: 'video' | 'project'; video: string };
  overall: WindowScore;
  /** Distinct (non-overlapping) worst windows, worst first. */
  top: CheckWindow[];
  /** Every window, in time order. */
  windows: RankedWindow[];
  cuts: CutEvent[];
  notes: string[];
  series: SeriesRow[];
}

export interface CheckResult extends CheckMetrics {
  ok: true;
  outDir: string;
  files: { metrics: string; report: string };
}

function parseWindow(raw: string | undefined): number {
  const value = raw === undefined ? DEFAULT_CHECK_WINDOW : parseZoomNumber('window', raw);
  if (value <= 0) throw new BayaanError(`--window must be greater than 0 (got ${value}).`);
  return value;
}

function parseTop(raw: string | undefined): number {
  const value = raw === undefined ? DEFAULT_CHECK_TOP : parseZoomNumber('top', raw);
  if (!Number.isInteger(value) || value < 1) throw new BayaanError(`--top must be a positive integer (got ${value}).`);
  return value;
}

/** Whole-video coarse pass: measures both videos once, then ranks sliding windows by drift into `.bayaan/diffs/check/`. */
export async function checkVideo(options: CheckOptions, output: Output, overrides: Partial<CompareDeps> = {}): Promise<CheckResult> {
  const deps: CompareDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, remotion: {}, ...overrides };
  const exec: ExecFn = (file, args, opts) => deps.exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const fps = parseFps(options.fps, DEFAULT_CHECK_FPS, MAX_CHECK_FPS);
  const windowSeconds = parseWindow(options.window);
  const threshold = parseThreshold(options.threshold, DEFAULT_CHECK_THRESHOLD);
  const topCount = parseTop(options.top);

  const outDir = path.join(workspaceRoot(workspaceFor(options, deps.cwd)), 'diffs', 'check');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const sources = await prepareSources({ ...options, from: 0, to: null, clampTo: true, workDir: outDir }, output, { ...deps, exec });
  const { signals } = await measure(sources, { fps, workDir: outDir, grid: false }, output);

  const count = signals.times.length;
  const size = Math.max(2, Math.round(windowSeconds * fps));
  const stepSamples = Math.max(1, Math.floor(size / 2));
  const windows = slidingWindows(count, size, stepSamples);
  const ranked = rankWindows(signals, windows);
  const rel = (target: string) => displayPath(target, deps.cwd);
  const top: CheckWindow[] = distinctWindows(ranked)
    .slice(0, topCount)
    .map((window) => ({
      ...window,
      hints: findHints(signals, window.start, window.end, 4),
      next: nextCommands(focusRange(window, signals.cuts, signals), rel(sources.reference.video), options, DEFAULT_DIFF_FPS),
    }));
  const score = ranked[0]?.score ?? 0;
  const overThreshold = ranked.filter((w) => w.score > threshold).length;

  const files = { metrics: path.join(outDir, 'metrics.json'), report: path.join(outDir, 'report.md') };
  const metrics: CheckMetrics = {
    version: 1,
    command: 'check',
    range: { from: signals.from, to: signals.to },
    fps,
    window: windowSeconds,
    step: roundSeconds(stepSamples / fps),
    threshold,
    weights: DEFAULT_WEIGHTS,
    score,
    drift: score > threshold,
    overThreshold,
    reference: { name: sources.reference.name, video: sources.reference.video, duration: sources.reference.info.duration },
    render: { kind: sources.render.kind, video: sources.render.video },
    overall: scoreWindow(signals, 0, count),
    top,
    windows: [...ranked].sort((a, b) => a.from - b.from),
    cuts: signals.cuts,
    notes: sources.notes,
    series: seriesRows(signals),
  };
  await writeFile(files.metrics, `${JSON.stringify(metrics, null, 2)}\n`);
  await writeFile(
    files.report,
    renderCheckReport({
      ...metrics,
      from: signals.from,
      to: signals.to,
      windowCount: windows.length,
      reference: rel(sources.reference.video),
      render: rel(sources.render.video),
      metrics: rel(files.metrics),
    }),
  );
  return { ok: true, ...metrics, outDir, files };
}

export async function runCheck(options: CheckOptions, output: Output, overrides: Partial<CompareDeps> = {}): Promise<ExitCodeValue> {
  const result = await checkVideo(options, output, overrides);
  output.result(result);
  const cwd = overrides.cwd ?? process.cwd();
  output.info(
    `Check ${result.range.from.toFixed(2)}–${result.range.to.toFixed(2)}s (${result.windows.length} windows of ${result.window}s @ ${result.fps} fps): ` +
      (result.drift ? `DRIFT — ${result.overThreshold} window(s) above ${result.threshold}` : `OK — all windows ≤ ${result.threshold}`),
  );
  for (const [index, window] of result.top.entries()) {
    const flag = window.score > result.threshold ? ' ⚠' : '';
    output.info(`  ${index + 1}. ${window.from.toFixed(2)}–${window.to.toFixed(2)}s  score ${window.score.toFixed(3)}${flag}  (${window.score > 0 ? window.main : 'no drift'})${window.hints[0] ? `  ${window.hints[0].message}` : ''}`);
  }
  for (const note of result.notes) output.info(`  note: ${note}`);
  if (
    result.drift &&
    result.cuts.every((c) => c.status === 'matched' && Math.abs(c.offset ?? 0) <= 0.04) &&
    result.windows.filter((w) => w.score > result.threshold).every((w) => w.main !== 'cuts' && w.main !== 'motion')
  ) {
    output.info(
      '  note: all cuts match (<=0.04s) and remaining drift is colour/luma/SSIM only — for footage-heavy recreations this may be intentional content difference.',
    );
  }
  output.info(`  report:  ${displayPath(result.files.report, cwd)}`);
  output.info(`  metrics: ${displayPath(result.files.metrics, cwd)}`);
  if (result.drift && result.top[0]) output.info(`  next:    ${result.top[0].next[1]}`);
  return result.drift ? ExitCode.DriftAboveThreshold : ExitCode.Ok;
}

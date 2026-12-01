import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import type { Output } from '../output.js';
import { renderDirName } from '../render/range.js';
import { displayPath, workspaceRoot } from '../workspace.js';
import { parseZoomNumber } from '../zoom/range.js';
import { focusRange, measure, nextCommands, prepareSources, workspaceFor, type CompareDeps, type SourceOptions } from '../diff/compare.js';
import type { CutEvent } from '../diff/cuts.js';
import { findHints, type Hint } from '../diff/hints.js';
import {
  DEFAULT_DIFF_THRESHOLD,
  DEFAULT_WEIGHTS,
  cutsIn,
  distinctWindows,
  rankWindows,
  scoreWindow,
  slidingWindows,
  type DriftWeights,
  type Signals,
  type WindowScore,
} from '../diff/metrics.js';
import { renderDiffReport, type ReportImage } from '../diff/report.js';

export const DEFAULT_DIFF_FPS = 10;
const MAX_DIFF_FPS = 60;
const MAX_SUB_WINDOWS = 5;

export interface DiffOptions extends SourceOptions {
  from: string;
  to: string;
  fps?: string;
  threshold?: string;
}

export interface SeriesRow {
  t: number;
  refEnergy: number | null;
  renderEnergy: number | null;
  refLuma: number;
  renderLuma: number;
  refColour: string;
  renderColour: string;
  ssim: number | null;
}

export interface DiffMetrics {
  version: 1;
  command: 'diff';
  range: { from: number; to: number };
  fps: number;
  threshold: number;
  weights: DriftWeights;
  score: number;
  drift: boolean;
  reference: { name: string | null; video: string; duration: number };
  render: { kind: 'video' | 'project'; video: string };
  window: WindowScore;
  subWindows: WindowScore[];
  cuts: CutEvent[];
  hints: Hint[];
  images: ReportImage[];
  labels: boolean;
  notes: string[];
  next: string[];
  series: SeriesRow[];
}

export interface DiffResult extends DiffMetrics {
  ok: true;
  outDir: string;
  files: { metrics: string; report: string };
}

export function parseThreshold(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = parseZoomNumber('threshold', raw);
  if (value < 0 || value > 1) throw new BayaanError(`--threshold must be between 0 and 1 (got ${value}).`);
  return value;
}

export function parseFps(raw: string | undefined, fallback: number, max = MAX_DIFF_FPS): number {
  const value = raw === undefined ? fallback : parseZoomNumber('fps', raw);
  if (value <= 0 || value > max) throw new BayaanError(`--fps must be greater than 0 and at most ${max} (got ${value}).`);
  return value;
}

export function seriesRows(signals: Signals): SeriesRow[] {
  return signals.times.map((t, k) => ({
    t,
    refEnergy: signals.ref.energy[k] ?? null,
    renderEnergy: signals.render.energy[k] ?? null,
    refLuma: signals.ref.luma[k] ?? 0,
    renderLuma: signals.render.luma[k] ?? 0,
    refColour: signals.ref.colour[k] ?? '#000000',
    renderColour: signals.render.colour[k] ?? '#000000',
    ssim: signals.ssim[k] ?? null,
  }));
}

/** Sub-window size for a diff: a quarter of the range, between 0.25s and 1s. */
export function subWindowSamples(duration: number, fps: number): number {
  const seconds = Math.min(1, Math.max(0.25, duration / 4));
  return Math.max(2, Math.round(seconds * fps));
}

function defaultDeps(overrides: Partial<CompareDeps>): CompareDeps {
  return { cwd: process.cwd(), exec: createExec(), resolve: {}, remotion: {}, ...overrides };
}

/** Compares one range of the render against the reference into `.bayaan/diffs/<from>-<to>@<fps>/`. */
export async function diffRange(options: DiffOptions, output: Output, overrides: Partial<CompareDeps> = {}): Promise<DiffResult> {
  const deps = defaultDeps(overrides);
  const exec: ExecFn = (file, args, opts) => deps.exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const from = parseZoomNumber('from', options.from);
  const to = parseZoomNumber('to', options.to);
  const fps = parseFps(options.fps, DEFAULT_DIFF_FPS);
  const threshold = parseThreshold(options.threshold, DEFAULT_DIFF_THRESHOLD);
  if (from < 0 || from >= to) throw new BayaanError(`--from (${from}) must be >= 0 and less than --to (${to}).`);

  const outDir = path.join(workspaceRoot(workspaceFor(options, deps.cwd)), 'diffs', renderDirName({ from, to, fps }));
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const sources = await prepareSources({ ...options, from, to, clampTo: false, workDir: outDir }, output, { ...deps, exec });

  const { signals, grids, labels } = await measure(sources, { fps, workDir: outDir, grid: true }, output);
  const count = signals.times.length;
  const window = scoreWindow(signals, 0, count);
  const size = subWindowSamples(to - from, fps);
  const subWindows = distinctWindows(rankWindows(signals, slidingWindows(count, size, Math.max(1, Math.floor(size / 2))))).slice(0, MAX_SUB_WINDOWS);
  const hints = findHints(signals, 0, count);
  const worst = subWindows[0] ?? window;
  const rel = (target: string) => displayPath(target, deps.cwd);
  const next = window.score > threshold ? nextCommands(focusRange(worst, signals.cuts, { from, to }), rel(sources.reference.video), options, fps) : [];

  const files = { metrics: path.join(outDir, 'metrics.json'), report: path.join(outDir, 'report.md') };
  const metrics: DiffMetrics = {
    version: 1,
    command: 'diff',
    range: { from, to },
    fps,
    threshold,
    weights: DEFAULT_WEIGHTS,
    score: window.score,
    drift: window.score > threshold,
    reference: { name: sources.reference.name, video: sources.reference.video, duration: sources.reference.info.duration },
    render: { kind: sources.render.kind, video: sources.render.video },
    window,
    subWindows,
    cuts: cutsIn(signals.cuts, from, to),
    hints,
    images: grids.map((grid) => ({ ...grid, file: rel(grid.file) })),
    labels,
    notes: sources.notes,
    next,
    series: seriesRows(signals),
  };
  await writeFile(files.metrics, `${JSON.stringify(metrics, null, 2)}\n`);
  await writeFile(
    files.report,
    renderDiffReport({
      ...metrics,
      from,
      to,
      reference: rel(sources.reference.video),
      render: rel(sources.render.video),
      metrics: rel(files.metrics),
    }),
  );
  return { ok: true, ...metrics, outDir, files };
}

export async function runDiff(options: DiffOptions, output: Output, overrides: Partial<CompareDeps> = {}): Promise<ExitCodeValue> {
  const result = await diffRange(options, output, overrides);
  output.result(result);
  const cwd = overrides.cwd ?? process.cwd();
  const verdict = result.drift ? `DRIFT (> ${result.threshold})` : `OK (≤ ${result.threshold})`;
  output.info(`Diff ${result.range.from.toFixed(2)}–${result.range.to.toFixed(2)}s @ ${result.fps} fps: score ${result.score.toFixed(3)} ${verdict}`);
  for (const hint of result.hints.slice(0, 3)) output.info(`  - ${hint.message}`);
  output.info(`  report:  ${displayPath(result.files.report, cwd)}`);
  output.info(`  metrics: ${displayPath(result.files.metrics, cwd)}`);
  if (result.images.length > 0) output.info(`  images:  ${result.images.length} side-by-side grid(s) in ${displayPath(result.outDir, cwd)}/`);
  for (const command of result.next) output.info(`  next:    ${command}`);
  return result.drift ? ExitCode.DriftAboveThreshold : ExitCode.Ok;
}

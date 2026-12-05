import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { renderRange } from '../commands/render-range.js';
import { BayaanError } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import type { ExecFn } from '../ffmpeg/run.js';
import { probeMedia, type MediaInfo } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import { escapeImagePattern, runFfmpeg, type MediaTools } from '../media/tools.js';
import { flattenText } from '../text.js';
import type { Output } from '../output.js';
import type { RemotionCliLookup } from '../render/remotion.js';
import { CUT_MATCH_TOLERANCE, cutEventSpan, matchCuts, type CutEvent } from './cuts.js';
import { analysisSize, extractSignals, gridLayout, type VideoInput } from './extract.js';
import { cutsIn, type Signals } from './metrics.js';
import { resolveReferenceVideo, type ReferenceVideo } from './reference.js';
import { buildSeries, sampleCount, sampleTimes, signalFps } from './signals.js';

/** Tolerance for a range end slightly past a video's probed duration (container rounding). */
const DURATION_TOLERANCE = 0.05;
/** At most this many side-by-side pairs are drawn for one diff; denser ranges are subsampled. */
export const MAX_GRID_PAIRS = 48;

export interface CompareDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  remotion: Partial<RemotionCliLookup>;
}

export interface SourceOptions {
  ref?: string;
  render?: string;
  project?: string;
  composition?: string;
  entry?: string;
}

export interface PreparedSources {
  tools: MediaTools;
  ffmpegFilters: Set<string>;
  reference: ReferenceVideo & { info: MediaInfo };
  render: {
    /** `video`: compared against `--render <video>`; `project`: frames rendered from the Remotion project. */
    kind: 'video' | 'project';
    /** Video file (for `project`, the clip assembled from the rendered frames). */
    video: string;
    input: VideoInput;
    /** Timeline end of the render (its duration for a video, the end of the rendered clip for a project). */
    end: number;
  };
  /** Compared range; `to` is shortened to the shorter video when `clampTo` was requested. */
  from: number;
  to: number;
  /** Where `.bayaan/` lives for this comparison: the project when given, else the current directory. */
  workspace: string;
  notes: string[];
}

/** Directory holding `.bayaan/` for a comparison: the project when given, else the current directory. */
export function workspaceFor(options: Pick<SourceOptions, 'project'>, cwd: string): string {
  return options.project === undefined ? cwd : path.resolve(cwd, options.project);
}

export async function resolveTools(deps: CompareDeps, output: Output): Promise<{ tools: MediaTools; filters: Set<string> }> {
  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, log: (message) => output.debug(message), ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  return { tools: { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec }, filters: await listFilters(ffmpeg.path, deps.exec) };
}

async function clipFromProject(
  tools: MediaTools,
  options: SourceOptions & { from: number; to: number; clampTo: boolean },
  workDir: string,
  output: Output,
  deps: CompareDeps,
): Promise<PreparedSources['render']> {
  const scanFrom = Math.max(0, options.from - CUT_MATCH_TOLERANCE);
  const rendered = await renderRange(
    {
      from: String(scanFrom),
      to: String(options.to + CUT_MATCH_TOLERANCE),
      project: options.project,
      composition: options.composition,
      entry: options.entry,
      clampToEnd: true,
    },
    output,
    { cwd: deps.cwd, exec: deps.exec, remotion: deps.remotion },
  );
  const end = rendered.range.to;
  if (!options.clampTo && end < options.to - DURATION_TOLERANCE) {
    throw new BayaanError(`--to (${options.to}) is beyond the end of composition "${rendered.composition.id}" (${roundSeconds(end)}s).`);
  }
  const sequenceDir = path.join(workDir, 'render-sequence');
  await rm(sequenceDir, { recursive: true, force: true });
  await mkdir(sequenceDir, { recursive: true });
  for (const [index, frame] of rendered.frames.entries()) {
    await copyFile(path.join(rendered.outDir, frame.file), path.join(sequenceDir, `${String(index).padStart(6, '0')}.jpg`));
  }
  const clip = path.join(workDir, 'render.mp4');
  try {
    await runFfmpeg(
      tools,
      [
        '-framerate', String(rendered.fps),
        '-start_number', '0',
        '-i', path.join(escapeImagePattern(sequenceDir), '%06d.jpg'),
        '-r', String(rendered.fps),
        '-c:v', 'mpeg4', '-q:v', '2', '-pix_fmt', 'yuv420p',
        clip,
      ],
      'assembling the rendered frames into a clip',
    );
  } finally {
    await rm(sequenceDir, { recursive: true, force: true });
  }
  return { kind: 'project', video: clip, input: { file: clip, offset: rendered.range.from, scanFrom: rendered.range.from, scanTo: end }, end };
}

/**
 * Resolves the reference and render for a comparison of `[from, to)`. With `clampTo`, `to` is shortened to the
 * shorter of the two videos (used by `check`); otherwise a range past either end is a usage error.
 */
export async function prepareSources(
  options: SourceOptions & { from: number; to: number | null; clampTo: boolean; workDir: string },
  output: Output,
  deps: CompareDeps,
): Promise<PreparedSources> {
  const { tools, filters } = await resolveTools(deps, output);
  const workspace = workspaceFor(options, deps.cwd);
  const reference = await resolveReferenceVideo(options.ref, [workspace, deps.cwd], deps.cwd);
  const info = await probeMedia(tools, reference.video);
  const notes: string[] = [];

  let to = options.to ?? info.duration;
  if (to > info.duration + DURATION_TOLERANCE) {
    throw new BayaanError(`--to (${to}) is beyond the end of the reference (${info.duration}s).`);
  }
  to = Math.min(to, info.duration);
  const { from } = options;
  if (from < 0 || from >= to) throw new BayaanError(`--from (${from}) must be >= 0 and less than --to (${to}).`);

  let render: PreparedSources['render'];
  if (options.render !== undefined) {
    const video = path.resolve(deps.cwd, options.render);
    const fileInfo = await stat(video).catch(() => undefined);
    if (!fileInfo?.isFile()) {
      throw new BayaanError(`Render video not found or not a regular file: ${options.render}`);
    }
    const renderInfo = await probeMedia(tools, video).catch((error: unknown) => {
      throw new BayaanError(`Render video not readable: ${options.render} (${(error as Error).message})`);
    });
    if (!options.clampTo && to > renderInfo.duration + DURATION_TOLERANCE) {
      throw new BayaanError(`--to (${to}) is beyond the end of the render (${renderInfo.duration}s).`);
    }
    render = {
      kind: 'video',
      video,
      input: { file: video, offset: 0, scanFrom: Math.max(0, from - CUT_MATCH_TOLERANCE), scanTo: Math.min(renderInfo.duration, to + CUT_MATCH_TOLERANCE) },
      end: renderInfo.duration,
    };
    if (Math.abs(renderInfo.duration - info.duration) > 1 / Math.max(info.fps, 1)) {
      notes.push(`Render is ${roundSeconds(renderInfo.duration)}s long, reference ${roundSeconds(info.duration)}s (${renderInfo.duration < info.duration ? 'render shorter' : 'render longer'} by ${roundSeconds(Math.abs(renderInfo.duration - info.duration))}s).`);
    }
  } else {
    await mkdir(options.workDir, { recursive: true });
    render = await clipFromProject(tools, { ...options, from, to, clampTo: options.clampTo }, options.workDir, output, deps);
  }
  if (options.clampTo && render.end < to) {
    notes.push(`Compared up to ${roundSeconds(render.end)}s, where the render ends (reference: ${roundSeconds(info.duration)}s).`);
    to = render.end;
  }
  return {
    tools,
    ffmpegFilters: filters,
    reference: { ...reference, info },
    render,
    from,
    to: roundSeconds(to),
    workspace,
    notes,
  };
}

export interface MeasureResult {
  signals: Signals;
  /** Side-by-side grid images with the time span each covers. */
  grids: { file: string; from: number; to: number }[];
  labels: boolean;
}

/** Measures both videos over `[from, to)` at `fps` in one ffmpeg pass; optionally writes side-by-side grids. */
export async function measure(
  sources: PreparedSources,
  options: { fps: number; workDir: string; grid: boolean },
  output: Output,
): Promise<MeasureResult> {
  const { from, to, reference, render, tools } = sources;
  const fps = options.fps;
  const count = sampleCount(from, to, fps);
  const size = analysisSize(reference.info.width, reference.info.height);
  const rate = signalFps(fps);
  const refInput: VideoInput = {
    file: reference.video,
    offset: 0,
    scanFrom: Math.max(0, from - CUT_MATCH_TOLERANCE),
    scanTo: Math.min(reference.info.duration, to + CUT_MATCH_TOLERANCE),
  };
  const gridStep = Math.max(1, Math.ceil(count / MAX_GRID_PAIRS));
  const gridFps = roundSeconds(fps / gridStep, 6);
  const layout = (labels: boolean) => gridLayout(reference.info.width, reference.info.height, gridFps, labels);
  const run = (labels: boolean) =>
    extractSignals(tools, options.workDir, {
      ref: refInput,
      render: render.input,
      from,
      to,
      fps,
      signalFps: rate,
      ...size,
      grid: options.grid ? layout(labels) : undefined,
    });

  let labels = options.grid && sources.ffmpegFilters.has('drawtext');
  let extracted;
  try {
    extracted = await run(labels);
  } catch (error) {
    if (!labels) throw error;
    output.debug(`Grid labels unavailable (${(error as Error).message.split('\n')[0]}); retrying without labels.`);
    labels = false;
    extracted = await run(false);
  }

  const series = (raw: Uint8Array) => buildSeries(raw, { signalRate: rate, sampleRate: fps, count });
  const ssim = Array.from({ length: count }, (_, k) => extracted.ssim[k] ?? null);
  const perImage = layout(labels).columns * layout(labels).rows;
  return {
    signals: {
      from,
      to,
      fps,
      times: sampleTimes(from, count, fps),
      ref: series(extracted.refRaw),
      render: series(extracted.renderRaw),
      ssim,
      cuts: matchCuts(extracted.refCuts, extracted.renderCuts),
    },
    grids: extracted.grids.map((file, index) => {
      const first = from + (index * perImage) / gridFps;
      return { file, from: roundSeconds(first), to: roundSeconds(Math.min(to, first + perImage / gridFps)) };
    }),
    labels,
  };
}

/** Quotes a command-line argument for a POSIX shell when needed. Control characters become spaces. */
export function shellQuote(value: string): string {
  const cleaned = flattenText(value);
  return /^[\w./@%+=:,-]+$/.test(cleaned) ? cleaned : `'${cleaned.replace(/'/g, `'\\''`)}'`;
}

/** Source flags to repeat in suggested follow-up commands, so they compare the same videos. */
export function sourceFlags(options: SourceOptions): string {
  const flags: string[] = [];
  if (options.ref !== undefined) flags.push('--ref', shellQuote(options.ref));
  if (options.render !== undefined) flags.push('--render', shellQuote(options.render));
  if (options.project !== undefined) flags.push('--project', shellQuote(options.project));
  if (options.composition !== undefined) flags.push('--composition', shellQuote(options.composition));
  if (options.entry !== undefined) flags.push('--entry', shellQuote(options.entry));
  return flags.length === 0 ? '' : ` ${flags.join(' ')}`;
}

/** Suggested repair commands for one range: zoom into the reference, then re-diff. */
export function nextCommands(range: { from: number; to: number }, referenceVideo: string, options: SourceOptions, diffFps: number): string[] {
  const from = range.from.toFixed(2);
  const to = range.to.toFixed(2);
  return [
    `bayaan zoom ${shellQuote(referenceVideo)} --from ${from} --to ${to} --fps 30`,
    `bayaan diff --from ${from} --to ${to} --fps ${diffFps}${sourceFlags(options)}`,
  ];
}

/** Padding added around a focus range so the zoom shows what leads into and out of the problem. */
const FOCUS_PADDING = 0.2;

/** A window widened to cover its cut events (both cut times) plus padding, clamped to `bounds`. */
export function focusRange(
  window: { from: number; to: number },
  cuts: readonly CutEvent[],
  bounds: { from: number; to: number },
): { from: number; to: number } {
  let { from, to } = window;
  for (const event of cutsIn(cuts, window.from, window.to).filter((e) => e.penalty > 0)) {
    const span = cutEventSpan(event);
    from = Math.min(from, span.start);
    to = Math.max(to, span.end);
  }
  return {
    from: roundSeconds(Math.max(bounds.from, from - FOCUS_PADDING)),
    to: roundSeconds(Math.min(bounds.to, to + FOCUS_PADDING)),
  };
}

import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { parseSceneCuts } from '../analysis/scenes.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import { detectCuts, mergeCuts, type DetectedCut } from './cuts.js';
import { SIGNAL_SIZE } from './signals.js';
import { parseSsimStats } from './ssim.js';

/** Width every video is scaled to before scene detection and SSIM, so both are measured at the same size. */
export const ANALYSIS_WIDTH = 320;

/** One video decoded for a diff. Timeline time `t` is file time `t - offset`. */
export interface VideoInput {
  file: string;
  /** Timeline time shown at file time 0 (a clip rendered for a range starts at the range start). */
  offset: number;
  /** Timeline span decoded for scene detection; covers the compared range plus padding to match cuts near its edges. */
  scanFrom: number;
  scanTo: number;
}

export interface GridLayout {
  /** Sampling rate of the side-by-side pairs. */
  fps: number;
  thumbWidth: number;
  thumbHeight: number;
  /** Pairs per row and rows per image. */
  columns: number;
  rows: number;
  /** Draw `ref <timestamp>` / `render` labels (needs the drawtext filter). */
  labels: boolean;
}

export interface ExtractOptions {
  ref: VideoInput;
  render: VideoInput;
  from: number;
  to: number;
  /** Sample rate for SSIM (and of the series built from the signal frames). */
  fps: number;
  /** Signal frame rate (motion energy, luma, colour). */
  signalFps: number;
  /** Analysis size (both videos are scaled to it, i.e. to the reference aspect ratio). */
  width: number;
  height: number;
  grid?: GridLayout;
}

export interface ExtractedSignals {
  refCuts: DetectedCut[];
  renderCuts: DetectedCut[];
  refRaw: Uint8Array;
  renderRaw: Uint8Array;
  ssim: (number | null)[];
  /** Side-by-side grid images (absolute paths), in time order. */
  grids: string[];
}

const FILES = {
  refScenes: 'ref-scenes.txt',
  renderScenes: 'render-scenes.txt',
  ssim: 'ssim.txt',
  refRaw: 'ref.rgb',
  renderRaw: 'render.rgb',
  grid: 'grid-%02d.jpg',
} as const;
const GRID_FILE = /^grid-\d{2,}\.jpg$/;

const num = (value: number) => String(roundSeconds(value, 6));
const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** Analysis size: {@link ANALYSIS_WIDTH} wide with the reference aspect ratio, even dimensions. */
export function analysisSize(width: number, height: number): { width: number; height: number } {
  return { width: ANALYSIS_WIDTH, height: even((ANALYSIS_WIDTH * height) / width) };
}

/** Side-by-side layout: the longer thumbnail side is 360 px; more pairs per row for portrait video. */
export function gridLayout(width: number, height: number, fps: number, labels: boolean): GridLayout {
  const portrait = height > width;
  const scale = 360 / Math.max(width, height);
  return {
    fps,
    thumbWidth: even(width * scale),
    thumbHeight: even(height * scale),
    columns: portrait ? 3 : 2,
    rows: portrait ? 2 : 4,
    labels,
  };
}

function inputArgs(input: VideoInput): string[] {
  const seek = input.scanFrom - input.offset;
  return [...(seek > 0 ? ['-ss', num(seek)] : []), '-t', num(input.scanTo - input.scanFrom), '-i', input.file];
}

function rangeTrim(input: VideoInput, from: number, to: number): string {
  return `trim=start=${num(from - input.scanFrom)}:duration=${num(to - from)},setpts=PTS-STARTPTS`;
}

function label(text: string): string {
  return `drawtext=text='${text}':x=4:y=4:fontsize=14:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=2`;
}

/** The single filter graph decoding both videos once: scene cuts, signal frames, SSIM and (optionally) grids. */
export function signalFilterGraph(options: ExtractOptions): string {
  const { from, to, fps, grid } = options;
  const chains: string[] = [];
  const branches = grid ? 4 : 3;
  for (const [index, key] of (['ref', 'render'] as const).entries()) {
    const input = options[key];
    const trim = rangeTrim(input, from, to);
    const scenes = key === 'ref' ? FILES.refScenes : FILES.renderScenes;
    const split = Array.from({ length: branches }, (_, b) => `[${key}${b}]`).join('');
    chains.push(`[${index}:v]scale=${options.width}:${options.height},setsar=1,split=${branches}${split}`);
    // gte(scene,0) keeps every frame but makes select compute and attach the scene score.
    chains.push(`[${key}0]select='gte(scene,0)',metadata=print:file=${scenes},nullsink`);
    chains.push(`[${key}1]${trim},fps=${options.signalFps}:round=up,scale=${SIGNAL_SIZE}:${SIGNAL_SIZE}:flags=area,format=rgb24[${key}_sig]`);
    chains.push(`[${key}2]${trim},fps=${fps}:round=up,format=gray[${key}_ssim]`);
    if (grid) {
      const text = grid.labels
        ? `,${label(key === 'ref' ? `ref %{pts\\:hms\\:${num(from)}}` : 'render')}`
        : '';
      const separator = key === 'ref' ? ',pad=iw+4:ih:0:0:white' : '';
      chains.push(`[${key}3]${trim},fps=${grid.fps}:round=up,scale=${grid.thumbWidth}:${grid.thumbHeight}${text}${separator}[${key}_grid]`);
    }
  }
  chains.push(`[ref_ssim][render_ssim]ssim=stats_file=${FILES.ssim},nullsink`);
  if (grid) {
    chains.push(`[ref_grid][render_grid]hstack,tile=${grid.columns}x${grid.rows}:padding=6:margin=4[grid]`);
  }
  return chains.join(';');
}

export function signalArgs(options: ExtractOptions): string[] {
  return [
    ...inputArgs(options.ref),
    ...inputArgs(options.render),
    '-filter_complex', signalFilterGraph(options),
    '-map', '[ref_sig]', '-f', 'rawvideo', FILES.refRaw,
    '-map', '[render_sig]', '-f', 'rawvideo', FILES.renderRaw,
    ...(options.grid ? ['-map', '[grid]', '-q:v', '3', '-start_number', '1', FILES.grid] : []),
  ];
}

function cutsFrom(text: string, input: VideoInput): DetectedCut[] {
  const frames = parseSceneCuts(text).map((frame) => ({ time: roundSeconds(input.scanFrom + frame.time), score: frame.score ?? 0 }));
  return mergeCuts(detectCuts(frames).filter((cut) => cut.time > input.scanFrom + 0.001 && cut.time < input.scanTo));
}

/**
 * Decodes both videos once (one ffmpeg run, working files in `workDir`) and returns the raw signals. Working
 * files other than the grid images are removed afterwards.
 */
export async function extractSignals(tools: MediaTools, workDir: string, options: ExtractOptions): Promise<ExtractedSignals> {
  const at = (name: string) => path.join(workDir, name);
  try {
    await runFfmpeg(tools, signalArgs(options), 'measuring reference and render signals', { cwd: workDir });
    const read = (name: string) => readFile(at(name), 'utf8').catch(() => '');
    const [refScenes, renderScenes, ssim, refRaw, renderRaw] = await Promise.all([
      read(FILES.refScenes),
      read(FILES.renderScenes),
      read(FILES.ssim),
      readFile(at(FILES.refRaw)),
      readFile(at(FILES.renderRaw)),
    ]);
    const grids = options.grid
      ? (await readdir(workDir)).filter((name) => GRID_FILE.test(name)).sort().map(at)
      : [];
    return {
      refCuts: cutsFrom(refScenes, options.ref),
      renderCuts: cutsFrom(renderScenes, options.render),
      refRaw: new Uint8Array(refRaw),
      renderRaw: new Uint8Array(renderRaw),
      ssim: parseSsimStats(ssim),
      grids,
    };
  } finally {
    await Promise.all(
      [FILES.refScenes, FILES.renderScenes, FILES.ssim, FILES.refRaw, FILES.renderRaw].map((name) => rm(at(name), { force: true })),
    );
  }
}

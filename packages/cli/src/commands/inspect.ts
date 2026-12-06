import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { cropBoxSchema, detectCropBox } from '../analysis/crop.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { buildContactSheet, gridPosition } from '../media/contact-sheet.js';
import { probeMedia } from '../media/probe.js';
import { roundSeconds } from '../media/time.js';
import type { MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath, slugify, workspaceRoot } from '../workspace.js';
import { parseZoomNumber } from '../zoom/range.js';
import { assertLocalVideoInput } from './analyze.js';

export const DEFAULT_INSPECT_TILES = 36;
export const DEFAULT_INSPECT_COLUMNS = 6;
const MAX_INSPECT_TILES = 100;
const DURATION_TOLERANCE = 0.05;

export interface InspectOptions {
  fps?: string;
  tiles?: string;
  columns?: string;
  from?: string;
  to?: string;
  out?: string;
}

export interface InspectDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

const inspectTileSchema = z.object({
  index: z.number().int(),
  row: z.number().int(),
  col: z.number().int(),
  timestamp: z.number(),
});

export const inspectResultSchema = z.object({
  ok: z.literal(true),
  video: z.string(),
  sheet: z.string(),
  metaFile: z.string(),
  meta: z.object({
    duration: z.number(),
    fps: z.number(),
    width: z.number().int(),
    height: z.number().int(),
    audioStreams: z.number().int(),
  }),
  crop: cropBoxSchema.nullable(),
  range: z.object({ from: z.number(), to: z.number() }),
  grid: z.object({
    tiles: z.number().int(),
    cols: z.number().int(),
    rows: z.number().int(),
    fps: z.number(),
  }),
  tiles: z.array(inspectTileSchema),
});

export type InspectResult = z.infer<typeof inspectResultSchema>;

function defaultSheetPath(videoPath: string, cwd: string): string {
  const stem = slugify(path.basename(videoPath, path.extname(videoPath))) || 'video';
  return path.join(workspaceRoot(cwd), 'inspect', `${stem}.jpg`);
}

function parsePositiveInt(name: string, raw: string, max: number): number {
  const value = parseZoomNumber(name, raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new BayaanError(`--${name} must be an integer between 1 and ${max} (got ${raw}).`);
  }
  return value;
}

/** Builds a tiled contact sheet + tile timestamp map for any local clip or render. */
export async function inspectVideo(
  video: string,
  options: InspectOptions = {},
  overrides: Partial<InspectDeps> = {},
): Promise<InspectResult> {
  const deps: InspectDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const videoPath = path.resolve(deps.cwd, video);
  await assertLocalVideoInput(video, videoPath);

  const outFile = options.out ? path.resolve(deps.cwd, options.out) : defaultSheetPath(videoPath, deps.cwd);
  if (options.out !== undefined && !isWithin(deps.cwd, outFile)) {
    throw new BayaanError(`--out must be inside the project directory (${deps.cwd}); got ${options.out}.`);
  }
  await assertNoSymlinkWithin(deps.cwd, outFile, 'write');

  const parsedColumns = options.columns === undefined ? DEFAULT_INSPECT_COLUMNS : parsePositiveInt('columns', options.columns, 20);
  const parsedFrom = options.from === undefined ? 0 : parseZoomNumber('from', options.from);
  if (parsedFrom < 0) throw new BayaanError(`--from must be >= 0 (got ${parsedFrom}).`);

  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const info = await probeMedia(tools, videoPath);
  const rawTo = options.to === undefined ? info.duration : parseZoomNumber('to', options.to);
  if (rawTo > info.duration + DURATION_TOLERANCE) {
    throw new BayaanError(`--to (${rawTo}) is beyond the end of the video (${info.duration}s).`);
  }
  const to = Math.min(rawTo, info.duration);
  if (parsedFrom >= to) {
    throw new BayaanError(`--from (${parsedFrom}) must be less than --to (${to}).`);
  }
  const span = to - parsedFrom;

  let requestedTiles: number;
  if (options.tiles !== undefined) {
    requestedTiles = parsePositiveInt('tiles', options.tiles, MAX_INSPECT_TILES);
  } else if (options.fps !== undefined) {
    const fps = parseZoomNumber('fps', options.fps);
    if (fps <= 0 || fps > 30) throw new BayaanError(`--fps must be between 0 and 30 (got ${options.fps}).`);
    requestedTiles = Math.min(MAX_INSPECT_TILES, Math.max(1, Math.round(span * fps)));
  } else {
    requestedTiles = DEFAULT_INSPECT_TILES;
  }

  await mkdir(path.dirname(outFile), { recursive: true });
  const [crop, layout] = await Promise.all([
    detectCropBox(tools, videoPath, { width: info.width, height: info.height, duration: info.duration }),
    buildContactSheet(tools, videoPath, outFile, {
      duration: span,
      from: parsedFrom,
      tiles: requestedTiles,
      columns: parsedColumns,
    }),
  ]);

  const tiles = Array.from({ length: layout.tiles }, (_, index) => {
    const { row, col } = gridPosition(index, layout.columns);
    return {
      index,
      row,
      col,
      timestamp: roundSeconds(Math.min(to, parsedFrom + index / layout.fps)),
    };
  });

  const ext = path.extname(outFile);
  const metaFile = ext ? `${outFile.slice(0, -ext.length)}.meta.json` : `${outFile}.meta.json`;
  if (!isWithin(deps.cwd, metaFile)) {
    throw new BayaanError(`--out metadata path must be inside the project directory (${deps.cwd}).`);
  }
  await assertNoSymlinkWithin(deps.cwd, metaFile, 'write');
  const rel = (target: string) => displayPath(target, deps.cwd);
  const result = inspectResultSchema.parse({
    ok: true,
    video: videoPath,
    sheet: rel(outFile),
    metaFile: rel(metaFile),
    meta: {
      duration: info.duration,
      fps: info.fps,
      width: info.width,
      height: info.height,
      audioStreams: info.audioStreams.length,
    },
    crop,
    range: { from: roundSeconds(parsedFrom), to: roundSeconds(to) },
    grid: { tiles: layout.tiles, cols: layout.columns, rows: layout.rows, fps: layout.fps },
    tiles,
  });
  await writeFile(metaFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

export async function runInspect(
  video: string,
  options: InspectOptions,
  output: Output,
  overrides: Partial<InspectDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await inspectVideo(video, options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  output.info(
    `Inspected ${path.basename(result.video)} (${result.range.from}–${result.range.to}s · ` +
      `${result.meta.width}x${result.meta.height} @ ${result.meta.fps} fps) → ${result.sheet}`,
  );
  if (result.crop) {
    output.info(`  crop   ${result.crop.width}x${result.crop.height}+${result.crop.x}+${result.crop.y}`);
  }
  output.info(`  grid   ${result.grid.cols}x${result.grid.rows} (${result.grid.tiles} tiles @ ${result.grid.fps} fps)`);
  output.info(`  meta   ${result.metaFile}`);
  return ExitCode.Ok;
}

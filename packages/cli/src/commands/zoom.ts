import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { annotateSheetWithBitmapLabels, formatZoomBadgeTimestamp } from '../media/bitmap-labels.js';
import { gridPosition } from '../media/contact-sheet.js';
import { escapeImagePattern, runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { workspaceRoot } from '../workspace.js';
import { findMotionPeak, parseMotionEnergy } from '../zoom/energy.js';
import { DIFF_STRIP_GAIN, diffStripFilter, motionSheetFilter, probeZoomSource, zoomThumbWidth } from '../zoom/ffmpeg.js';
import {
  ZOOM_DEFAULT_FPS,
  formatZoomSeconds,
  parseZoomNumber,
  validateZoomRange,
  zoomDirName,
  zoomFrameFileName,
  zoomFrameTimestamp,
  zoomGrid,
  type ZoomRange,
} from '../zoom/range.js';

const peakSchema = z.object({ index: z.number().int(), timestamp: z.number(), file: z.string(), energy: z.number() });
const zoomGridSchema = z.object({ cols: z.number().int(), rows: z.number().int(), thumbWidth: z.number().int() });

export const zoomMetaSchema = z.object({
  version: z.literal(1),
  video: z.string(),
  range: z.object({ from: z.number(), to: z.number() }),
  fps: z.number(),
  frameCount: z.number().int(),
  labels: z.boolean(),
  labelMethod: z.enum(['drawtext', 'bitmap', 'none']).optional(),
  diffStripGain: z.number(),
  grid: zoomGridSchema.optional(),
  frames: z.array(
    z.object({
      index: z.number().int(),
      row: z.number().int().optional(),
      col: z.number().int().optional(),
      timestamp: z.number(),
      file: z.string(),
      /** Mean absolute luma difference (0–255) from the previous frame; null for the first frame. */
      energy: z.number().nullable(),
    }),
  ),
  peak: peakSchema.nullable(),
});

export const zoomResultSchema = z.object({
  ok: z.literal(true),
  video: z.string(),
  outDir: z.string(),
  range: z.object({ from: z.number(), to: z.number(), videoDuration: z.number() }),
  fps: z.number(),
  frameCount: z.number().int(),
  expectedFrameCount: z.number().int(),
  labels: z.boolean(),
  labelMethod: z.enum(['drawtext', 'bitmap', 'none']).optional(),
  grid: zoomGridSchema.optional(),
  files: z.object({ frames: z.string(), motionSheet: z.string(), diffStrip: z.string(), meta: z.string() }),
  peak: peakSchema.nullable(),
  warnings: z.array(z.string()),
});

export type ZoomMeta = z.infer<typeof zoomMetaSchema>;
export type ZoomResult = z.infer<typeof zoomResultSchema>;

export interface ZoomOptions {
  from: string;
  to: string;
  fps?: string;
  out?: string;
}

export interface ZoomDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

const SEQUENCE_PATTERN = '%06d.jpg';
const SEQUENCE_FILE = /^\d{6}\.jpg$/;

function sequencePath(framesDir: string): string {
  return path.join(escapeImagePattern(framesDir), SEQUENCE_PATTERN);
}

function sequenceInput(framesDir: string, fps: number): string[] {
  return ['-framerate', String(fps), '-start_number', '1', '-i', sequencePath(framesDir)];
}

const singleImage = ['-frames:v', '1', '-update', '1', '-q:v', '3'];

/** Extracts one time range at high fps with a motion contact sheet, difference strip and meta.json. */
export async function zoom(video: string, options: ZoomOptions, output: Output, overrides: Partial<ZoomDeps> = {}): Promise<ZoomResult> {
  const deps: ZoomDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const exec: ExecFn = (file, args, opts) => deps.exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const resolveDeps: Partial<ResolveDeps> = { exec, log: (message) => output.debug(message), ...deps.resolve };

  const range: ZoomRange = {
    from: parseZoomNumber('from', options.from),
    to: parseZoomNumber('to', options.to),
    fps: parseZoomNumber('fps', options.fps ?? String(ZOOM_DEFAULT_FPS)),
  };
  const videoPath = path.resolve(deps.cwd, video);
  if (!existsSync(videoPath) || !statSync(videoPath).isFile()) {
    throw new BayaanError(`Video not found: ${video}`);
  }

  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec };
  const { duration } = await probeZoomSource(tools, videoPath);
  const { expectedFrames, warnings } = validateZoomRange(range, duration);
  for (const warning of warnings) output.error(`warning: ${warning}`);

  const outDir = options.out
    ? path.resolve(deps.cwd, options.out)
    : path.join(workspaceRoot(deps.cwd), 'zoom', zoomDirName(range));
  if (options.out !== undefined && !isWithin(deps.cwd, outDir)) {
    throw new BayaanError(`--out must be inside the project directory (${deps.cwd}); got ${options.out}.`);
  }
  await assertNoSymlinkWithin(deps.cwd, outDir, 'write');
  const framesDir = path.join(outDir, 'frames');
  await assertNoSymlinkWithin(outDir, framesDir, 'delete');
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });

  // -ss before -i seeks and then decodes accurately to the exact start; -t bounds the range.
  await runFfmpeg(
    tools,
    [
      '-ss', String(range.from),
      '-i', videoPath,
      '-t', String(range.to - range.from),
      '-map', '0:v:0',
      '-vf', `fps=${range.fps}`,
      '-q:v', '2',
      '-start_number', '1',
      sequencePath(framesDir),
    ],
    'extracting frames',
  );
  const sequence = (await readdir(framesDir)).filter((name) => SEQUENCE_FILE.test(name)).sort();
  const frameCount = sequence.length;
  if (frameCount < 2) {
    throw new BayaanError(`ffmpeg produced only ${frameCount} frame(s) for this range; widen it or raise --fps.`);
  }

  const motionSheet = path.join(outDir, 'motion-sheet.jpg');
  const sheetGrid = zoomGrid(frameCount);
  const sheetLayout = { ...sheetGrid, thumbWidth: zoomThumbWidth(sheetGrid.cols) };
  const renderSheet = (labelOffset: number | null) =>
    runFfmpeg(
      tools,
      [...sequenceInput(framesDir, range.fps), '-vf', motionSheetFilter(sheetLayout, labelOffset), ...singleImage, motionSheet],
      'rendering the motion sheet',
    );
  let labels = false;
  let labelMethod: 'drawtext' | 'bitmap' | 'none' = 'none';
  if ((await listFilters(ffmpeg.path, exec)).has('drawtext')) {
    try {
      await renderSheet(range.from);
      labels = true;
      labelMethod = 'drawtext';
    } catch (error) {
      output.debug(`Timestamp labels unavailable (${(error as Error).message.split('\n')[0]}); retrying with bitmap fallback.`);
    }
  } else {
    output.debug('ffmpeg has no drawtext filter; using pure-JS bitmap timestamp label fallback.');
  }
  if (!labels) {
    await renderSheet(null);
    const badgeTexts = Array.from({ length: frameCount }, (_, index) =>
      formatZoomBadgeTimestamp(zoomFrameTimestamp(range, index)),
    );
    try {
      await annotateSheetWithBitmapLabels(
        tools,
        motionSheet,
        { cols: sheetLayout.cols, rows: sheetLayout.rows, padding: 2, margin: 0 },
        badgeTexts,
      );
      labels = true;
      labelMethod = 'bitmap';
    } catch (error) {
      output.debug(`Bitmap timestamp labels unavailable (${(error as Error).message.split('\n')[0]}); leaving sheet unlabelled.`);
    }
  }

  const diffStrip = path.join(outDir, 'diff-strip.jpg');
  const diffGrid = zoomGrid(frameCount - 1);
  // Overrides the shared base `-loglevel error` so the metadata filter's per-frame YAVG lines are logged.
  const { stderr: diffLog } = await runFfmpeg(
    tools,
    [
      '-loglevel', 'info',
      ...sequenceInput(framesDir, range.fps),
      '-vf', diffStripFilter({ ...diffGrid, thumbWidth: zoomThumbWidth(diffGrid.cols) }),
      ...singleImage,
      diffStrip,
    ],
    'rendering the difference strip',
  );
  const energy = parseMotionEnergy(diffLog, range.fps, frameCount);

  const frames: ZoomMeta['frames'] = [];
  for (const [index, name] of sequence.entries()) {
    const timestamp = Number(formatZoomSeconds(zoomFrameTimestamp(range, index)));
    const file = zoomFrameFileName(timestamp);
    await rename(path.join(framesDir, name), path.join(framesDir, file));
    const { row, col } = gridPosition(index, sheetLayout.cols);
    frames.push({ index, row, col, timestamp, file: `frames/${file}`, energy: energy[index] ?? null });
  }
  const motionPeak = findMotionPeak(energy);
  const peakFrame = motionPeak ? frames[motionPeak.index] : undefined;
  const peak = motionPeak && peakFrame
    ? { index: motionPeak.index, timestamp: peakFrame.timestamp, file: peakFrame.file, energy: motionPeak.energy }
    : null;

  const grid = { cols: sheetLayout.cols, rows: sheetLayout.rows, thumbWidth: sheetLayout.thumbWidth };
  const metaPath = path.join(outDir, 'meta.json');
  const meta = zoomMetaSchema.parse({
    version: 1,
    video: videoPath,
    range: { from: range.from, to: range.to },
    fps: range.fps,
    frameCount,
    labels,
    labelMethod,
    diffStripGain: DIFF_STRIP_GAIN,
    grid,
    frames,
    peak,
  });
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  return zoomResultSchema.parse({
    ok: true,
    video: videoPath,
    outDir,
    range: { from: range.from, to: range.to, videoDuration: duration },
    fps: range.fps,
    frameCount,
    expectedFrameCount: expectedFrames,
    labels,
    labelMethod,
    grid,
    files: { frames: framesDir, motionSheet, diffStrip, meta: metaPath },
    peak,
    warnings,
  });
}

export async function runZoom(
  video: string,
  options: ZoomOptions,
  output: Output,
  overrides: Partial<ZoomDeps> = {},
): Promise<ExitCodeValue> {
  const result = await zoom(video, options, output, overrides);
  output.result(result);
  const cwd = overrides.cwd ?? process.cwd();
  const show = (target: string) => path.relative(cwd, target) || '.';
  output.info(
    `Zoomed ${formatZoomSeconds(result.range.from)}–${formatZoomSeconds(result.range.to)}s @ ${result.fps} fps → ${result.frameCount} frames`,
  );
  output.info(`  frames:       ${show(result.files.frames)}/`);
  const labelNote =
    result.labelMethod === 'bitmap'
      ? ' (bitmap timestamp labels: drawtext unavailable)'
      : result.labels
        ? ''
        : ' (no timestamp labels: see meta.json grid rows/cols)';
  output.info(`  motion sheet: ${show(result.files.motionSheet)}${labelNote}`);
  output.info(`  diff strip:   ${show(result.files.diffStrip)}`);
  output.info(`  meta:         ${show(result.files.meta)}`);
  if (result.peak) {
    output.info(`  peak motion:  ${formatZoomSeconds(result.peak.timestamp)}s (energy ${result.peak.energy.toFixed(2)}) ${result.peak.file}`);
  }
  return ExitCode.Ok;
}

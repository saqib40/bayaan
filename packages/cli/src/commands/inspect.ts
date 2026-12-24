import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { audioDynamicsSchema, detectBeats } from '../analysis/beats.js';
import { cropBoxSchema, detectCropBox, type CropBox } from '../analysis/crop.js';
import {
  DEFAULT_MAX_TRUE_PEAK_DBFS,
  DEFAULT_TARGET_LUFS,
  analyzeCutAudioAlignment,
  analyzeEditorialPacing,
  analyzeMotionRanges,
  audioLoudnessSchema,
  audioSyncSchema,
  edgeSeamSchema,
  editorialPacingSchema,
  inspectEdgeSeams,
  measureAudioLoudness,
  motionAnalysisSchema,
  type EdgeSeam,
  type EditorialPacing,
} from '../analysis/inspect-qa.js';
import { detectScenes } from '../analysis/scenes.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { annotateSheetWithBitmapLabels, formatBadgeTimestamp } from '../media/bitmap-labels.js';
import { buildContactSheet, buildFastSeekContactSheet, gridPosition } from '../media/contact-sheet.js';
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
  step?: string;
  tiles?: string;
  columns?: string;
  from?: string;
  to?: string;
  out?: string;
  fastSeek?: boolean;
  audioQc?: boolean;
  targetLufs?: string;
  maxTruePeak?: string;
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
  fastSeek: z.boolean().optional(),
  motion: motionAnalysisSchema,
  edgeSeams: z.array(edgeSeamSchema),
  audio: z
    .object({
      dynamics: audioDynamicsSchema,
      sync: audioSyncSchema,
      loudness: audioLoudnessSchema.optional(),
    })
    .nullable(),
  editorial: editorialPacingSchema.optional(),
  warnings: z.array(z.string()),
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

function filterRedundantCropBorders(seams: readonly EdgeSeam[], crop: CropBox | null, width: number, height: number): EdgeSeam[] {
  if (!crop) return [...seams];
  return seams.filter((seam) => {
    if (seam.kind !== 'dark-border') return true;
    if (seam.edge === 'left' && crop.x >= 16) return false;
    if (seam.edge === 'right' && width - (crop.x + crop.width) >= 16) return false;
    if (seam.edge === 'top' && crop.y >= 16) return false;
    if (seam.edge === 'bottom' && height - (crop.y + crop.height) >= 16) return false;
    return true;
  });
}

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
  const targetLufs = options.targetLufs === undefined ? DEFAULT_TARGET_LUFS : parseZoomNumber('target-lufs', options.targetLufs);
  const maxTruePeakDbfs =
    options.maxTruePeak === undefined ? DEFAULT_MAX_TRUE_PEAK_DBFS : parseZoomNumber('max-true-peak', options.maxTruePeak);
  const runAudioQc = options.audioQc !== false;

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

  const fastSeek = options.fastSeek === true || options.step !== undefined;
  let stepTimestamps: number[] | null = null;
  let requestedTiles: number;
  let cappedStepWarning: string | null = null;
  if (options.step !== undefined) {
    const step = parseZoomNumber('step', options.step);
    if (step <= 0) throw new BayaanError(`--step must be > 0 (got ${options.step}).`);
    const maxTiles = options.tiles !== undefined ? parsePositiveInt('tiles', options.tiles, MAX_INSPECT_TILES) : MAX_INSPECT_TILES;
    const all: number[] = [];
    for (let t = parsedFrom; t < Math.max(parsedFrom + 0.001, to - 0.05); t += step) {
      all.push(roundSeconds(t));
      if (all.length >= maxTiles) {
        if (t + step < to - 0.05) {
          cappedStepWarning = `Capped --step ${step}s at ${maxTiles} tiles (raise --tiles or --step to cover the full range).`;
        }
        break;
      }
    }
    stepTimestamps = all.length > 0 ? all : [roundSeconds(parsedFrom)];
    requestedTiles = stepTimestamps.length;
  } else if (options.tiles !== undefined) {
    requestedTiles = parsePositiveInt('tiles', options.tiles, MAX_INSPECT_TILES);
  } else if (options.fps !== undefined) {
    const fps = parseZoomNumber('fps', options.fps);
    if (fps <= 0 || fps > 30) throw new BayaanError(`--fps must be between 0 and 30 (got ${options.fps}).`);
    requestedTiles = Math.min(MAX_INSPECT_TILES, Math.max(1, Math.round(span * fps)));
  } else {
    requestedTiles = DEFAULT_INSPECT_TILES;
  }
  if (fastSeek && stepTimestamps === null) {
    stepTimestamps = Array.from({ length: requestedTiles }, (_, index) =>
      roundSeconds(Math.min(Math.max(parsedFrom, to - 0.05), parsedFrom + (index * span) / requestedTiles)),
    );
  }

  await mkdir(path.dirname(outFile), { recursive: true });
  const ext = path.extname(outFile);
  const stemPath = ext ? outFile.slice(0, -ext.length) : outFile;
  const edgeTemp = `${stemPath}.edge-probe.gray`;

  let crop: CropBox | null = null;
  let layout: Awaited<ReturnType<typeof buildContactSheet>>;
  let motion: z.infer<typeof motionAnalysisSchema>;
  let edgeSeams: EdgeSeam[] = [];
  let audio: z.infer<typeof inspectResultSchema>['audio'] = null;
  let editorial: EditorialPacing | undefined;
  const warnings: string[] = [];

  if (fastSeek && stepTimestamps) {
    layout = await buildFastSeekContactSheet(tools, videoPath, outFile, {
      timestamps: stepTimestamps,
      columns: parsedColumns,
    });
    motion = { sampleFps: 0, meanMotion: 0, activeRange: null, deadRanges: [] };
    warnings.push('Fast-seek mode active: skipped full-decode motion, crop, edge-seam, and audio QA checks.');
    if (cappedStepWarning) warnings.push(cappedStepWarning);
  } else {
    const cropPromise = detectCropBox(tools, videoPath, { width: info.width, height: info.height, duration: info.duration });
    const audioStream = info.audioStreams[0]?.index ?? null;
    const [detectedCrop, sheetLayout, motionRes, rawEdgeSeams, scenes, beats, loudness] = await Promise.all([
      cropPromise,
      buildContactSheet(tools, videoPath, outFile, {
        duration: span,
        from: parsedFrom,
        tiles: requestedTiles,
        columns: parsedColumns,
      }),
      analyzeMotionRanges(tools, videoPath, { from: parsedFrom, to, sourceFps: info.fps }),
      inspectEdgeSeams(tools, videoPath, edgeTemp, { from: parsedFrom, to, width: info.width, height: info.height }),
      audioStream !== null && runAudioQc
        ? cropPromise.then((c) => detectScenes(tools, videoPath, { threshold: 0.3, duration: info.duration, crop: c }))
        : Promise.resolve(null),
      audioStream !== null && runAudioQc ? detectBeats(tools, videoPath, audioStream) : Promise.resolve(null),
      audioStream !== null && runAudioQc
        ? measureAudioLoudness(tools, videoPath, audioStream, { from: parsedFrom, to, targetLufs, maxTruePeakDbfs })
        : Promise.resolve(null),
    ]);

    crop = detectedCrop;
    layout = sheetLayout;
    motion = motionRes;
    edgeSeams = filterRedundantCropBorders(rawEdgeSeams, crop, info.width, info.height);
    audio =
      scenes && beats && beats.dynamics
        ? {
            dynamics: beats.dynamics,
            sync: analyzeCutAudioAlignment(
              scenes.cuts.filter((c) => c.time >= parsedFrom && c.time <= to),
              beats.beats.filter((b) => b.time >= parsedFrom && b.time <= to),
            ),
            ...(loudness ? { loudness } : {}),
          }
        : null;

    if (motion.activeRange === null) {
      warnings.push(`No frame motion detected (mean delta ${motion.meanMotion} < 0.4) — clip appears frozen/static.`);
    } else {
      for (const dead of motion.deadRanges) {
        warnings.push(`Frozen/static segment ${dead.from}–${dead.to}s (${dead.duration}s).`);
      }
    }
    for (const seam of edgeSeams) {
      const label = seam.kind === 'dark-border' ? 'baked dark border' : 'edge seam';
      warnings.push(`${seam.edge} ${label} (~${seam.widthPx}px; edge luma ${seam.edgeMean} vs interior ${seam.interiorMean}).`);
    }
    if (loudness) warnings.push(...loudness.warnings);
    editorial = analyzeEditorialPacing({
      dynamics: audio?.dynamics ?? null,
      motion,
      range: { from: roundSeconds(parsedFrom), to: roundSeconds(to) },
    });
    warnings.push(...editorial.warnings);
  }

  const tiles = Array.from({ length: layout.tiles }, (_, index) => {
    const { row, col } = gridPosition(index, layout.columns);
    const timestamp = stepTimestamps
      ? (stepTimestamps[index] ?? parsedFrom)
      : roundSeconds(Math.min(to, parsedFrom + index / layout.fps));
    return { index, row, col, timestamp };
  });

  await annotateSheetWithBitmapLabels(
    tools,
    outFile,
    { cols: layout.columns, rows: layout.rows, padding: 4, margin: 4 },
    tiles.map((tile) => formatBadgeTimestamp(tile.timestamp)),
  );

  const metaFile = `${stemPath}.meta.json`;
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
    ...(fastSeek ? { fastSeek: true } : {}),
    motion,
    edgeSeams,
    audio,
    ...(editorial ? { editorial } : {}),
    warnings,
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
  if (result.fastSeek) {
    output.info('  mode   fast-seek (full-decode QA skipped)');
  } else {
    output.info(
      `  motion mean ${result.motion.meanMotion}` +
        (result.motion.activeRange
          ? ` · active ${result.motion.activeRange.from}–${result.motion.activeRange.to}s`
          : ' · active: none (frozen)'),
    );
  }
  if (result.audio?.loudness) {
    const { integratedLufs, lra, truePeakDbfs } = result.audio.loudness;
    const fmt = (value: number | null, unit: string) => (value === null ? 'n/a' : `${value.toFixed(1)} ${unit}`);
    output.info(`  loud   I ${fmt(integratedLufs, 'LUFS')} · LRA ${fmt(lra, 'LU')} · True Peak ${fmt(truePeakDbfs, 'dBFS')}`);
  }
  if (result.audio?.sync && result.audio.sync.cutsCount > 0 && result.audio.sync.beatsCount > 0) {
    output.info(
      `  audio  ${result.audio.sync.alignedCuts}/${result.audio.sync.cutsCount} cuts on beat (<= ${result.audio.sync.toleranceSeconds}s)`,
    );
  }
  for (const warning of result.warnings) {
    output.info(`  warn   ${warning}`);
  }
  output.info(`  grid   ${result.grid.cols}x${result.grid.rows} (${result.grid.tiles} tiles @ ${result.grid.fps} fps)`);
  output.info(`  meta   ${result.metaFile}`);
  return ExitCode.Ok;
}

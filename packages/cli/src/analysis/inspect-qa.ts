import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Beat } from './beats.js';
import type { SceneCut } from './scenes.js';

/** Consecutive frame luma delta (0-255) below which frames are considered frozen/dead. */
export const DEAD_MOTION_YAVG = 0.4;
const MIN_DEAD_RANGE_SECONDS = 0.35;
const EDGE_SCAN_PX = 16;
const DARK_BORDER_MAX_LUMA = 18;
const DARK_BORDER_MIN_CONTRAST = 20;
const SEAM_MIN_JUMP = 25;
const AUDIO_ALIGN_TOLERANCE_S = 0.08;

export const timeSpanSchema = z.object({
  from: z.number(),
  to: z.number(),
  duration: z.number(),
});

export const motionAnalysisSchema = z.object({
  sampleFps: z.number(),
  meanMotion: z.number(),
  activeRange: timeSpanSchema.nullable(),
  deadRanges: z.array(timeSpanSchema),
});

export const edgeSeamSchema = z.object({
  edge: z.enum(['left', 'right', 'top', 'bottom']),
  kind: z.enum(['dark-border', 'seam']),
  widthPx: z.number().int().positive(),
  edgeMean: z.number(),
  interiorMean: z.number(),
});

export const audioSyncSchema = z.object({
  cutsCount: z.number().int(),
  beatsCount: z.number().int(),
  alignedCuts: z.number().int(),
  toleranceSeconds: z.number(),
  maxOffsetSeconds: z.number().nullable(),
  meanAbsOffsetSeconds: z.number().nullable(),
  offBeatCuts: z.array(z.number()),
});

export type TimeSpan = z.infer<typeof timeSpanSchema>;
export type MotionAnalysis = z.infer<typeof motionAnalysisSchema>;
export type EdgeSeam = z.infer<typeof edgeSeamSchema>;
export type AudioSyncSummary = z.infer<typeof audioSyncSchema>;

export interface MotionSample {
  time: number;
  energy: number;
}

/**
 * Computes dead/frozen ranges and the active moving span from consecutive frame luma deltas.
 */
export function summarizeMotionSamples(
  samples: readonly MotionSample[],
  from: number,
  to: number,
  sampleFps: number,
): MotionAnalysis {
  const span = Math.max(0, to - from);
  if (samples.length === 0) {
    return { sampleFps, meanMotion: 0, activeRange: null, deadRanges: [] };
  }

  const meanMotion = roundSeconds(samples.reduce((sum, s) => sum + s.energy, 0) / samples.length, 3);
  const halfStep = 0.5 / Math.max(1, sampleFps);
  const minDead = Math.min(MIN_DEAD_RANGE_SECONDS, Math.max(0.2, span * 0.5));

  const deadRanges: TimeSpan[] = [];
  let runStart = -1;
  for (let i = 0; i <= samples.length; i += 1) {
    const sample = samples[i];
    const isDead = sample !== undefined && sample.energy < DEAD_MOTION_YAVG;
    if (isDead) {
      if (runStart === -1) runStart = i;
      continue;
    }
    if (runStart !== -1) {
      const lastIdx = i - 1;
      const startTime = runStart === 0 ? from : roundSeconds(Math.max(from, (samples[runStart] as MotionSample).time - halfStep));
      const endTime = lastIdx === samples.length - 1 ? to : roundSeconds(Math.min(to, (samples[lastIdx] as MotionSample).time + halfStep));
      const duration = roundSeconds(endTime - startTime);
      if (duration >= minDead) deadRanges.push({ from: startTime, to: endTime, duration });
      runStart = -1;
    }
  }

  const moving = samples.filter((s) => s.energy >= DEAD_MOTION_YAVG);
  const firstMoving = moving[0];
  const lastMoving = moving.at(-1);
  const activeRange =
    firstMoving && lastMoving
      ? (() => {
          const activeFrom = roundSeconds(Math.max(from, firstMoving.time - halfStep));
          const activeTo = roundSeconds(Math.min(to, lastMoving.time + halfStep));
          return { from: activeFrom, to: activeTo, duration: roundSeconds(Math.max(0, activeTo - activeFrom)) };
        })()
      : null;

  return { sampleFps, meanMotion, activeRange, deadRanges };
}

/** Measures per-frame consecutive pixel motion deltas inside `[from, to)` via FFmpeg `tblend`. */
export async function analyzeMotionRanges(
  tools: MediaTools,
  input: string,
  options: { from: number; to: number; sourceFps: number },
): Promise<MotionAnalysis> {
  const span = Math.max(0.05, options.to - options.from);
  const sampleFps = roundSeconds(Math.max(2, Math.min(options.sourceFps, span <= 4 ? 15 : span <= 15 ? 8 : 4)), 3);
  const result = await runFfmpeg(
    tools,
    [
      '-ss', String(options.from),
      '-i', input,
      '-t', String(span),
      '-map', '0:v:0',
      '-an',
      '-vf',
      `fps=${sampleFps},scale=160:-2,tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-`,
      '-f', 'null',
      '-',
    ],
    'analyzing motion energy',
  );
  const samples: MotionSample[] = parseMetadataPrint(result.stdout)
    .map((frame) => ({
      time: roundSeconds(options.from + frame.ptsTime),
      energy: Number(frame.values['lavfi.signalstats.YAVG']),
    }))
    .filter((entry) => Number.isFinite(entry.energy));

  return summarizeMotionSamples(samples, roundSeconds(options.from), roundSeconds(options.to), sampleFps);
}

function meanRange(arr: Float64Array, start: number, end: number): number {
  let sum = 0;
  let count = 0;
  for (let i = start; i < end; i += 1) {
    sum += arr[i] ?? 0;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

function classifyEdgeStrip(
  edge: EdgeSeam['edge'],
  outerMeans: Float64Array,
  interiorMean: number,
): EdgeSeam | null {
  let darkPx = 0;
  while (darkPx < EDGE_SCAN_PX && (outerMeans[darkPx] ?? 255) <= DARK_BORDER_MAX_LUMA) {
    darkPx += 1;
  }
  if (darkPx >= 2) {
    const borderMean = meanRange(outerMeans, 0, darkPx);
    if (interiorMean - borderMean >= DARK_BORDER_MIN_CONTRAST) {
      return {
        edge,
        kind: 'dark-border',
        widthPx: darkPx,
        edgeMean: roundSeconds(borderMean, 1),
        interiorMean: roundSeconds(interiorMean, 1),
      };
    }
  }

  const adjacent = meanRange(outerMeans, 4, EDGE_SCAN_PX);
  let seamPx = 0;
  while (seamPx < 4 && Math.abs((outerMeans[seamPx] ?? adjacent) - adjacent) >= SEAM_MIN_JUMP) {
    seamPx += 1;
  }
  if (seamPx >= 1) {
    return {
      edge,
      kind: 'seam',
      widthPx: seamPx,
      edgeMean: roundSeconds(meanRange(outerMeans, 0, seamPx), 1),
      interiorMean: roundSeconds(adjacent, 1),
    };
  }
  return null;
}

/**
 * Inspects outer 16px edges of packed 8-bit grayscale frames (`width * height * frames`) for
 * baked-in thin dark borders (2-16 px) or hairline edge seams (1-3 px).
 */
export function detectEdgeSeams(rawGray: Uint8Array, width: number, height: number): EdgeSeam[] {
  const frameBytes = width * height;
  if (width < 48 || height < 48 || frameBytes <= 0 || rawGray.length < frameBytes) return [];
  const frames = Math.floor(rawGray.length / frameBytes);

  const leftCols = new Float64Array(EDGE_SCAN_PX);
  const rightCols = new Float64Array(EDGE_SCAN_PX);
  const topRows = new Float64Array(EDGE_SCAN_PX);
  const bottomRows = new Float64Array(EDGE_SCAN_PX);
  let leftInterior = 0;
  let rightInterior = 0;
  let topInterior = 0;
  let bottomInterior = 0;

  for (let f = 0; f < frames; f += 1) {
    const base = f * frameBytes;
    for (let y = 0; y < height; y += 1) {
      const rowOffset = base + y * width;
      for (let i = 0; i < EDGE_SCAN_PX; i += 1) {
        leftCols[i] = (leftCols[i] ?? 0) + (rawGray[rowOffset + i] ?? 0);
        rightCols[i] = (rightCols[i] ?? 0) + (rawGray[rowOffset + width - 1 - i] ?? 0);
        leftInterior += rawGray[rowOffset + EDGE_SCAN_PX + i] ?? 0;
        rightInterior += rawGray[rowOffset + width - 1 - EDGE_SCAN_PX - i] ?? 0;
      }
    }
    for (let i = 0; i < EDGE_SCAN_PX; i += 1) {
      const topRow = base + i * width;
      const botRow = base + (height - 1 - i) * width;
      const topIn = base + (EDGE_SCAN_PX + i) * width;
      const botIn = base + (height - 1 - EDGE_SCAN_PX - i) * width;
      for (let x = 0; x < width; x += 1) {
        topRows[i] = (topRows[i] ?? 0) + (rawGray[topRow + x] ?? 0);
        bottomRows[i] = (bottomRows[i] ?? 0) + (rawGray[botRow + x] ?? 0);
        topInterior += rawGray[topIn + x] ?? 0;
        bottomInterior += rawGray[botIn + x] ?? 0;
      }
    }
  }

  for (let i = 0; i < EDGE_SCAN_PX; i += 1) {
    leftCols[i] = (leftCols[i] ?? 0) / (frames * height);
    rightCols[i] = (rightCols[i] ?? 0) / (frames * height);
    topRows[i] = (topRows[i] ?? 0) / (frames * width);
    bottomRows[i] = (bottomRows[i] ?? 0) / (frames * width);
  }
  const hNorm = frames * height * EDGE_SCAN_PX;
  const wNorm = frames * width * EDGE_SCAN_PX;

  return [
    classifyEdgeStrip('left', leftCols, leftInterior / hNorm),
    classifyEdgeStrip('right', rightCols, rightInterior / hNorm),
    classifyEdgeStrip('top', topRows, topInterior / wNorm),
    classifyEdgeStrip('bottom', bottomRows, bottomInterior / wNorm),
  ].filter((entry): entry is EdgeSeam => entry !== null);
}

/** Samples up to 4 native-resolution grayscale frames inside `[from, to)` and checks for edge seams. */
export async function inspectEdgeSeams(
  tools: MediaTools,
  input: string,
  tempFile: string,
  options: { from: number; to: number; width: number; height: number },
): Promise<EdgeSeam[]> {
  const span = Math.max(0.05, options.to - options.from);
  const sampleFps = roundSeconds(Math.min(2, Math.max(0.2, 4 / span)), 4);
  try {
    await runFfmpeg(
      tools,
      [
        '-ss', String(options.from),
        '-i', input,
        '-t', String(span),
        '-map', '0:v:0',
        '-an',
        '-vf', `fps=${sampleFps},format=gray`,
        '-frames:v', '4',
        '-f', 'rawvideo',
        tempFile,
      ],
      'checking frame edges',
    );
    const raw = await readFile(tempFile);
    return detectEdgeSeams(raw, options.width, options.height);
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined);
  }
}

/** Compares visual cut timestamps against audio beat onsets within `toleranceSeconds`. */
export function analyzeCutAudioAlignment(
  cuts: readonly SceneCut[],
  beats: readonly Beat[],
  toleranceSeconds = AUDIO_ALIGN_TOLERANCE_S,
): AudioSyncSummary {
  if (cuts.length === 0 || beats.length === 0) {
    return {
      cutsCount: cuts.length,
      beatsCount: beats.length,
      alignedCuts: 0,
      toleranceSeconds,
      maxOffsetSeconds: null,
      meanAbsOffsetSeconds: null,
      offBeatCuts: cuts.map((cut) => cut.time),
    };
  }

  const offsets: number[] = [];
  const offBeatCuts: number[] = [];
  let alignedCuts = 0;

  for (const cut of cuts) {
    let best = Number.POSITIVE_INFINITY;
    for (const beat of beats) {
      const dist = Math.abs(cut.time - beat.time);
      if (dist < best) best = dist;
    }
    const rounded = roundSeconds(best);
    offsets.push(rounded);
    if (rounded <= toleranceSeconds) alignedCuts += 1;
    else offBeatCuts.push(cut.time);
  }

  return {
    cutsCount: cuts.length,
    beatsCount: beats.length,
    alignedCuts,
    toleranceSeconds,
    maxOffsetSeconds: roundSeconds(Math.max(...offsets)),
    meanAbsOffsetSeconds: roundSeconds(offsets.reduce((sum, v) => sum + v, 0) / offsets.length),
    offBeatCuts,
  };
}

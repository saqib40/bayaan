import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { AudioDynamics, Beat } from './beats.js';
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

export const audioLoudnessSchema = z.object({
  integratedLufs: z.number().nullable(),
  lra: z.number().nullable(),
  truePeakDbfs: z.number().nullable(),
  targetLufs: z.number(),
  maxTruePeakDbfs: z.number(),
  warnings: z.array(z.string()),
});

export const editorialPacingSchema = z.object({
  leadingSilentSeconds: z.number().nullable(),
  trailingSilentSeconds: z.number().nullable(),
  leadingDeadMotionSeconds: z.number(),
  trailingDeadMotionSeconds: z.number(),
  warnings: z.array(z.string()),
});

export type TimeSpan = z.infer<typeof timeSpanSchema>;
export type MotionAnalysis = z.infer<typeof motionAnalysisSchema>;
export type EdgeSeam = z.infer<typeof edgeSeamSchema>;
export type AudioSyncSummary = z.infer<typeof audioSyncSchema>;
export type AudioLoudness = z.infer<typeof audioLoudnessSchema>;
export type EditorialPacing = z.infer<typeof editorialPacingSchema>;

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

export const DEFAULT_TARGET_LUFS = -14;
export const DEFAULT_MAX_TRUE_PEAK_DBFS = -1.0;

function parseDbValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '-inf' || normalized === 'inf' || normalized === 'nan') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? roundSeconds(value, 1) : null;
}

/** Builds loudness warnings from integrated LUFS, LRA, and true peak against web/YouTube targets. */
export function evaluateLoudnessWarnings(
  metrics: { integratedLufs: number | null; lra: number | null; truePeakDbfs: number | null },
  options: { targetLufs?: number; maxTruePeakDbfs?: number } = {},
): string[] {
  const targetLufs = options.targetLufs ?? DEFAULT_TARGET_LUFS;
  const maxTruePeakDbfs = options.maxTruePeakDbfs ?? DEFAULT_MAX_TRUE_PEAK_DBFS;
  const warnings: string[] = [];

  if (metrics.truePeakDbfs !== null) {
    if (metrics.truePeakDbfs > 0) {
      warnings.push(`Audio clipping: true peak ${metrics.truePeakDbfs.toFixed(1)} dBFS exceeds 0.0 dBFS.`);
    } else if (metrics.truePeakDbfs > maxTruePeakDbfs) {
      warnings.push(
        `True peak ${metrics.truePeakDbfs.toFixed(1)} dBFS exceeds max target ${maxTruePeakDbfs.toFixed(1)} dBFS.`,
      );
    }
  }
  if (metrics.integratedLufs !== null) {
    if (metrics.integratedLufs < -24) {
      warnings.push(`Audio mix is very quiet: integrated loudness ${metrics.integratedLufs.toFixed(1)} LUFS (< -24 LUFS).`);
    } else if (Math.abs(metrics.integratedLufs - targetLufs) > 3) {
      warnings.push(
        `Integrated loudness ${metrics.integratedLufs.toFixed(1)} LUFS is outside ${targetLufs.toFixed(1)} ± 3.0 LUFS target.`,
      );
    }
  }
  if (metrics.lra !== null && metrics.lra > 12) {
    warnings.push(`High loudness range: LRA ${metrics.lra.toFixed(1)} LU (> 12.0 LU) — consider leveling/compression.`);
  }
  return warnings;
}

/**
 * Parses the `Summary:` block emitted by FFmpeg `ebur128=peak=true` on stderr into structured
 * integrated loudness (LUFS), loudness range (LU), and true peak (dBFS).
 */
export function parseEbur128Summary(
  stderr: string,
  options: { targetLufs?: number; maxTruePeakDbfs?: number } = {},
): AudioLoudness {
  const targetLufs = options.targetLufs ?? DEFAULT_TARGET_LUFS;
  const maxTruePeakDbfs = options.maxTruePeakDbfs ?? DEFAULT_MAX_TRUE_PEAK_DBFS;
  const summaryIndex = stderr.lastIndexOf('Summary:');
  const block = summaryIndex >= 0 ? stderr.slice(summaryIndex) : stderr;

  const integratedMatch = /Integrated loudness:[\s\S]*?\bI:\s*(-?inf|-?\d+(?:\.\d+)?)\s*LUFS/i.exec(block);
  const lraMatch = /Loudness range:[\s\S]*?\bLRA:\s*(-?inf|-?\d+(?:\.\d+)?)\s*LU/i.exec(block);
  const peakMatch = /True peak:[\s\S]*?\bPeak:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dBFS/i.exec(block);

  const integratedLufs = parseDbValue(integratedMatch?.[1]);
  const lra = parseDbValue(lraMatch?.[1]);
  const truePeakDbfs = parseDbValue(peakMatch?.[1]);
  const warnings = evaluateLoudnessWarnings({ integratedLufs, lra, truePeakDbfs }, { targetLufs, maxTruePeakDbfs });

  return audioLoudnessSchema.parse({
    integratedLufs,
    lra,
    truePeakDbfs,
    targetLufs,
    maxTruePeakDbfs,
    warnings,
  });
}

/** Measures integrated loudness (LUFS), LRA (LU), and true peak (dBFS) via FFmpeg `ebur128=peak=true`. */
export async function measureAudioLoudness(
  tools: MediaTools,
  input: string,
  audioStream: number,
  options: { from?: number; to?: number; targetLufs?: number; maxTruePeakDbfs?: number } = {},
): Promise<AudioLoudness> {
  const rangeArgs: string[] = [];
  if (options.from !== undefined && options.from > 0) rangeArgs.push('-ss', String(options.from));
  const span = options.to !== undefined ? options.to - (options.from ?? 0) : undefined;
  const durationArgs = span !== undefined && span > 0 ? ['-t', String(span)] : [];
  const { stderr } = await runFfmpeg(
    tools,
    [
      '-loglevel', 'info',
      ...rangeArgs,
      '-i', input,
      ...durationArgs,
      '-map', `0:${audioStream}`,
      '-vn',
      '-af', 'ebur128=peak=true',
      '-f', 'null',
      '-',
    ],
    'measuring audio loudness (ebur128)',
  );
  return parseEbur128Summary(stderr, options);
}

const EDGE_TOLERANCE_S = 0.2;
const LEADING_SILENCE_WARN_S = 2.0;
const TRAILING_SILENCE_WARN_S = 1.5;

/**
 * Flags weak openings (prolonged leading silence or dead intro motion) and dead trailing holds
 * (including handheld/gameplay tails where camera sway defeats pixel-freeze detection).
 */
export function analyzeEditorialPacing(input: {
  dynamics: AudioDynamics | null;
  motion: MotionAnalysis;
  range: { from: number; to: number };
}): EditorialPacing {
  const { dynamics, motion, range } = input;
  const span = Math.max(0, range.to - range.from);
  const warnings: string[] = [];

  let leadingSilentSeconds: number | null = null;
  let trailingSilentSeconds: number | null = null;
  if (dynamics) {
    if (dynamics.peak === null) {
      leadingSilentSeconds = roundSeconds(span);
      trailingSilentSeconds = roundSeconds(span);
    } else {
      let lead = 0;
      let trail = 0;
      for (const silence of dynamics.silences) {
        if (silence.to <= range.from || silence.from >= range.to) continue;
        const clippedFrom = Math.max(range.from, silence.from);
        const clippedTo = Math.min(range.to, silence.to);
        const clippedDur = roundSeconds(Math.max(0, clippedTo - clippedFrom));
        if (clippedDur <= 0) continue;
        if (silence.from <= range.from + EDGE_TOLERANCE_S && clippedFrom <= range.from + EDGE_TOLERANCE_S) {
          lead = Math.max(lead, clippedDur);
        }
        if (silence.to >= range.to - EDGE_TOLERANCE_S && clippedTo >= range.to - EDGE_TOLERANCE_S) {
          trail = Math.max(trail, clippedDur);
        }
      }
      leadingSilentSeconds = roundSeconds(lead);
      trailingSilentSeconds = roundSeconds(trail);
    }
  }

  let leadingDeadMotionSeconds = 0;
  let trailingDeadMotionSeconds = 0;
  for (const dead of motion.deadRanges) {
    if (dead.to <= range.from || dead.from >= range.to) continue;
    const clippedFrom = Math.max(range.from, dead.from);
    const clippedTo = Math.min(range.to, dead.to);
    const clippedDur = roundSeconds(Math.max(0, clippedTo - clippedFrom));
    if (clippedDur <= 0) continue;
    if (dead.from <= range.from + EDGE_TOLERANCE_S && clippedFrom <= range.from + EDGE_TOLERANCE_S) {
      leadingDeadMotionSeconds = Math.max(leadingDeadMotionSeconds, clippedDur);
    }
    if (dead.to >= range.to - EDGE_TOLERANCE_S && clippedTo >= range.to - EDGE_TOLERANCE_S) {
      trailingDeadMotionSeconds = Math.max(trailingDeadMotionSeconds, clippedDur);
    }
  }

  if (span >= 4) {
    if (dynamics && dynamics.peak === null) {
      warnings.push(`Audio track is completely silent across the inspected ${span.toFixed(1)}s range.`);
    } else {
      if (leadingSilentSeconds !== null && leadingSilentSeconds >= LEADING_SILENCE_WARN_S) {
        warnings.push(
          `Weak hook / leading silence: ${leadingSilentSeconds.toFixed(1)}s of silence at start — consider starting on voice or action.`,
        );
      }
      if (trailingSilentSeconds !== null && trailingSilentSeconds >= TRAILING_SILENCE_WARN_S) {
        warnings.push(
          `Trailing silent hold: ${trailingSilentSeconds.toFixed(1)}s of silence at end — trim the tail if unintended.`,
        );
      }
    }
  }

  return editorialPacingSchema.parse({
    leadingSilentSeconds,
    trailingSilentSeconds,
    leadingDeadMotionSeconds: roundSeconds(leadingDeadMotionSeconds),
    trailingDeadMotionSeconds: roundSeconds(trailingDeadMotionSeconds),
    warnings,
  });
}

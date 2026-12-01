import { dominantColors } from '../analysis/palette.js';
import { roundSeconds } from '../media/time.js';

/** Signal frames are squashed to SIGNAL_SIZE × SIGNAL_SIZE rgb24 pixels: enough for luma, colour and motion energy. */
export const SIGNAL_SIZE = 48;
export const SIGNAL_FRAME_BYTES = SIGNAL_SIZE * SIGNAL_SIZE * 3;
/** Motion energy is measured at no less than this rate, then averaged into the (coarser) sample buckets. */
export const MIN_SIGNAL_FPS = 30;

/** Per-sample signals of one video over the compared range. Index k covers `[from + k/fps, from + (k+1)/fps)`. */
export interface SignalSeries {
  /** Mean luma (0–255) of the bucket. */
  luma: number[];
  /** Mean absolute luma difference (0–255) between consecutive signal frames in the bucket; null when unmeasured. */
  energy: (number | null)[];
  /** Dominant colour of the bucket as `#rrggbb`. */
  colour: string[];
  /** Signal frames actually decoded (fewer than expected when the video ends early). */
  frames: number;
}

/** Signal frame rate: the smallest multiple of `sampleFps` that is at least {@link MIN_SIGNAL_FPS}. */
export function signalFps(sampleFps: number): number {
  return roundSeconds(sampleFps * Math.max(1, Math.ceil(MIN_SIGNAL_FPS / sampleFps - 1e-9)), 6);
}

/** Number of samples in `[from, to)` at `fps` (a partial final period counts as one sample). */
export function sampleCount(from: number, to: number, fps: number): number {
  return Math.max(0, Math.ceil(roundSeconds((to - from) * fps, 6)));
}

export function sampleTimes(from: number, count: number, fps: number): number[] {
  return Array.from({ length: count }, (_, k) => roundSeconds(from + k / fps));
}

function grayOf(pixels: Uint8Array): Float32Array {
  const gray = new Float32Array(pixels.length / 3);
  for (let i = 0, p = 0; p < gray.length; i += 3, p += 1) {
    gray[p] = 0.299 * (pixels[i] as number) + 0.587 * (pixels[i + 1] as number) + 0.114 * (pixels[i + 2] as number);
  }
  return gray;
}

function meanOf(values: Float32Array): number {
  let sum = 0;
  for (const value of values) sum += value;
  return values.length === 0 ? 0 : sum / values.length;
}

function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs((a[i] as number) - (b[i] as number));
  return a.length === 0 ? 0 : sum / a.length;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const average = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/**
 * Buckets packed rgb24 signal frames (decoded at `signalRate` from the range start) into `count` samples at
 * `sampleRate`. When the video ends early the last decoded bucket is held, as a player would, with zero motion.
 */
export function buildSeries(
  raw: Uint8Array,
  options: { signalRate: number; sampleRate: number; count: number; frameBytes?: number },
): SignalSeries {
  const frameBytes = options.frameBytes ?? SIGNAL_FRAME_BYTES;
  const frames = Math.floor(raw.length / frameBytes);
  const buckets = Array.from({ length: options.count }, () => ({
    luma: [] as number[],
    energy: [] as number[],
    pixels: [] as Uint8Array[],
  }));
  let previous: Float32Array | undefined;
  for (let j = 0; j < frames; j += 1) {
    const pixels = raw.subarray(j * frameBytes, (j + 1) * frameBytes);
    const gray = grayOf(pixels);
    const bucket = buckets[Math.floor((j * options.sampleRate) / options.signalRate + 1e-6)];
    if (bucket) {
      bucket.luma.push(meanOf(gray));
      bucket.pixels.push(pixels);
      if (previous) bucket.energy.push(meanAbsDiff(previous, gray));
    }
    previous = gray;
  }

  const series: SignalSeries = { luma: [], energy: [], colour: [], frames };
  for (const [k, bucket] of buckets.entries()) {
    if (bucket.luma.length === 0) {
      series.luma.push(series.luma[k - 1] ?? 0);
      series.energy.push(k === 0 ? null : 0);
      series.colour.push(series.colour[k - 1] ?? '#000000');
      continue;
    }
    series.luma.push(round2(average(bucket.luma)));
    series.energy.push(bucket.energy.length === 0 ? null : round2(average(bucket.energy)));
    const joined = new Uint8Array(bucket.pixels.length * frameBytes);
    bucket.pixels.forEach((p, i) => joined.set(p, i * frameBytes));
    series.colour.push(dominantColors(joined, 1)[0]?.hex ?? '#000000');
  }
  return series;
}

export function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const MAX_RGB_DISTANCE = Math.hypot(255, 255, 255);

/** Euclidean RGB distance between two `#rrggbb` colours, normalized to 0..1. */
export function colourDistance(a: string, b: string): number {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return Math.hypot(ar - br, ag - bg, ab - bb) / MAX_RGB_DISTANCE;
}

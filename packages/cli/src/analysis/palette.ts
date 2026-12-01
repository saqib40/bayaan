import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { fpsFilter } from '../media/frames.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Scene } from './scenes.js';

/** Each sampled frame is scaled down to SAMPLE_SIZE × SAMPLE_SIZE RGB pixels before counting colors. */
export const SAMPLE_SIZE = 16;

export const paletteColorSchema = z.object({ hex: z.string().regex(/^#[0-9a-f]{6}$/), weight: z.number() });
export const paletteFileSchema = z.object({
  sampleFps: z.number(),
  overall: z.array(paletteColorSchema),
  scenes: z.array(
    z.object({ index: z.number().int(), start: z.number(), end: z.number(), colors: z.array(paletteColorSchema) }),
  ),
});

export type PaletteColor = z.infer<typeof paletteColorSchema>;
export type PaletteFile = z.infer<typeof paletteFileSchema>;

export interface SampledFrame {
  time: number;
  /** Packed rgb24 pixels. */
  pixels: Uint8Array;
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

interface Bucket {
  count: number;
  r: number;
  g: number;
  b: number;
}

/**
 * Dominant colors of packed rgb24 pixels: quantizes to 4 bits per channel, averages the real colors
 * in each bucket, merges visually close buckets and returns the heaviest ones (weights sum to ≤ 1).
 */
export function dominantColors(pixels: Uint8Array, maxColors = 5, mergeDistance = 32): PaletteColor[] {
  const total = Math.floor(pixels.length / 3);
  if (total === 0) return [];
  const buckets = new Map<number, Bucket>();
  for (let i = 0; i < total * 3; i += 3) {
    const r = pixels[i] as number;
    const g = pixels[i + 1] as number;
    const b = pixels[i + 2] as number;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }

  const merged: Bucket[] = [];
  for (const bucket of [...buckets.values()].sort((a, b) => b.count - a.count)) {
    const mean = (x: Bucket) => [x.r / x.count, x.g / x.count, x.b / x.count] as const;
    const [r, g, b] = mean(bucket);
    const near = merged.find((m) => {
      const [mr, mg, mb] = mean(m);
      return Math.hypot(mr - r, mg - g, mb - b) <= mergeDistance;
    });
    if (near) {
      near.count += bucket.count;
      near.r += bucket.r;
      near.g += bucket.g;
      near.b += bucket.b;
    } else {
      merged.push({ ...bucket });
    }
  }

  return merged
    .sort((a, b) => b.count - a.count)
    .slice(0, maxColors)
    .map((m) => ({ hex: toHex(m.r / m.count, m.g / m.count, m.b / m.count), weight: roundSeconds(m.count / total) }))
    .filter((color) => color.weight >= 0.01);
}

function concat(frames: readonly SampledFrame[]): Uint8Array {
  const out = new Uint8Array(frames.reduce((sum, f) => sum + f.pixels.length, 0));
  let offset = 0;
  for (const frame of frames) {
    out.set(frame.pixels, offset);
    offset += frame.pixels.length;
  }
  return out;
}

/** Per-scene palettes from frames sampled across the video; a scene shorter than the sampling interval uses the frame nearest its midpoint. */
export function buildPalette(frames: readonly SampledFrame[], scenes: readonly Scene[], sampleFps: number): PaletteFile {
  return paletteFileSchema.parse({
    sampleFps,
    overall: dominantColors(concat(frames)),
    scenes: scenes.map((scene) => {
      let inScene = frames.filter((f) => f.time >= scene.start && f.time < scene.end);
      if (inScene.length === 0 && frames.length > 0) {
        const mid = (scene.start + scene.end) / 2;
        const nearest = frames.reduce((best, f) => (Math.abs(f.time - mid) < Math.abs(best.time - mid) ? f : best));
        inScene = [nearest];
      }
      return { index: scene.index, start: scene.start, end: scene.end, colors: dominantColors(concat(inScene)) };
    }),
  });
}

/** Samples tiny rgb24 frames at `fps` via a scratch raw file (exec output is text-only). */
export async function sampleFrames(
  tools: MediaTools,
  input: string,
  scratchFile: string,
  fps: number,
): Promise<SampledFrame[]> {
  try {
    await runFfmpeg(
      tools,
      [
        '-i', input,
        '-map', '0:v:0',
        '-an',
        '-vf', `${fpsFilter(fps)},scale=${SAMPLE_SIZE}:${SAMPLE_SIZE}:flags=area,format=rgb24`,
        '-f', 'rawvideo',
        scratchFile,
      ],
      'sampling colors',
    );
    const raw = await readFile(scratchFile);
    const frameBytes = SAMPLE_SIZE * SAMPLE_SIZE * 3;
    const frames: SampledFrame[] = [];
    for (let i = 0; (i + 1) * frameBytes <= raw.length; i += 1) {
      frames.push({ time: roundSeconds(i / fps), pixels: new Uint8Array(raw.subarray(i * frameBytes, (i + 1) * frameBytes)) });
    }
    return frames;
  } finally {
    await rm(scratchFile, { force: true });
  }
}

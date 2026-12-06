import { z } from 'zod';
import { fpsFilter } from '../media/frames.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';

/** Bounding box of active video pixels inside a potentially letterboxed/pillarboxed frame. */
export const cropBoxSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
});

export type CropBox = z.infer<typeof cropBoxSchema>;

/** Minimum frame dimensions to treat as non-black content (avoids tiny 16x16 artifacts on fade-ins). */
const MIN_CROP_SIZE = 32;
/** Trigger auto-crop only when static bars cover more than 15% of the frame area. */
const MAX_ACTIVE_AREA_RATIO = 0.85;
const CROP_LINE = /\bcrop=(\d+):(\d+):(\d+):(\d+)/g;

/**
 * Parses `cropdetect` stderr lines into the union bounding box of non-black content across sampled
 * frames. Returns null when bars cover <=15% of the frame or when no usable crop box was emitted.
 */
export function parseCropDetect(stderr: string, frameWidth: number, frameHeight: number): CropBox | null {
  if (frameWidth <= 0 || frameHeight <= 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX2 = 0;
  let maxY2 = 0;
  let count = 0;

  for (const match of stderr.matchAll(CROP_LINE)) {
    const w = Number(match[1]);
    const h = Number(match[2]);
    const x = Number(match[3]);
    const y = Number(match[4]);
    if (w < MIN_CROP_SIZE || h < MIN_CROP_SIZE || x < 0 || y < 0 || x + w > frameWidth || y + h > frameHeight) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX2 = Math.max(maxX2, x + w);
    maxY2 = Math.max(maxY2, y + h);
    count += 1;
  }

  if (count === 0) return null;
  const width = maxX2 - minX;
  const height = maxY2 - minY;
  if (width <= 0 || height <= 0) return null;
  // Only treat true letterbox (full width, cropped height) or pillarbox (full height, cropped width) as bars;
  // a box inset on both axes is an interior element over a dark background rather than framing bars.
  const fullWidth = minX <= 4 && width >= frameWidth - 8;
  const fullHeight = minY <= 4 && height >= frameHeight - 8;
  if (fullWidth === fullHeight) return null;
  const areaRatio = (width * height) / (frameWidth * frameHeight);
  if (areaRatio > MAX_ACTIVE_AREA_RATIO) return null;
  return cropBoxSchema.parse({ width, height, x: minX, y: minY });
}

/**
 * Samples up to ~12 frames via FFmpeg `cropdetect` to find static letterbox or pillarbox bars.
 * Returns null for full-frame videos or when bars cover <=15% of the frame.
 */
export async function detectCropBox(
  tools: MediaTools,
  input: string,
  options: { width: number; height: number; duration: number },
): Promise<CropBox | null> {
  const sampleFps = options.duration > 0 ? Math.min(2, Math.max(0.2, 12 / options.duration)) : 1;
  const { stderr } = await runFfmpeg(
    tools,
    [
      '-loglevel', 'info',
      '-i', input,
      '-map', '0:v:0',
      '-an',
      '-vf', `${fpsFilter(sampleFps)},cropdetect=limit=24:round=2:reset=0`,
      '-f', 'null',
      '-',
    ],
    'detecting active crop area',
  );
  return parseCropDetect(stderr, options.width, options.height);
}

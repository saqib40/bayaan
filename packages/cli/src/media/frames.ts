import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { frameFileName, roundSeconds } from './time.js';
import { escapeImagePattern, runFfmpeg, type MediaTools } from './tools.js';

export interface ExtractFramesOptions {
  /** Frames per second to sample. */
  fps: number;
  /** Start of the range in seconds (default 0). */
  from?: number;
  /** End of the range in seconds (default: end of input). */
  to?: number;
  /** Optional output width in pixels; height keeps the aspect ratio. */
  width?: number;
  /** JPEG quality for ffmpeg's `-q:v` (2 = best, 31 = worst). */
  quality?: number;
}

export interface ExtractedFrame {
  time: number;
  file: string;
}

/**
 * `fps` filter that samples, for each output slot k, the frame actually on screen at k/fps (the last
 * frame with pts ≤ k/fps). The default `round=near` would show the next shot up to half a period early.
 */
export function fpsFilter(fps: number): string {
  return `fps=${fps}:round=up`;
}

/** Builds the ffmpeg range arguments placed before `-i` (fast, frame-accurate input seeking). */
export function rangeArgs(from?: number, to?: number): string[] {
  const args: string[] = [];
  if (from !== undefined && from > 0) args.push('-ss', String(from));
  if (to !== undefined) args.push('-t', String(roundSeconds(to - (from ?? 0), 6)));
  return args;
}

/**
 * Extracts frames at a fixed rate into `outDir` (recreated, so re-runs are idempotent) and names each
 * JPG after its timestamp in the input, e.g. `t000012.250.jpg`.
 */
export async function extractFrames(
  tools: MediaTools,
  input: string,
  outDir: string,
  options: ExtractFramesOptions,
): Promise<ExtractedFrame[]> {
  const from = options.from ?? 0;
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const filters = [fpsFilter(options.fps)];
  if (options.width) filters.push(`scale=${options.width}:-2`);
  await runFfmpeg(
    tools,
    [
      ...rangeArgs(options.from, options.to),
      '-i', input,
      '-map', '0:v:0',
      '-an',
      '-vf', filters.join(','),
      '-q:v', String(options.quality ?? 3),
      '-start_number', '0',
      path.join(escapeImagePattern(outDir), '%06d.jpg'),
    ],
    'extracting frames',
  );

  const numbered = (await readdir(outDir)).filter((name) => /^\d{6}\.jpg$/.test(name)).sort();
  const frames: ExtractedFrame[] = [];
  for (const name of numbered) {
    const time = roundSeconds(from + Number(name.slice(0, 6)) / options.fps);
    const file = path.join(outDir, frameFileName(time));
    await rename(path.join(outDir, name), file);
    frames.push({ time, file });
  }
  return frames;
}

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fpsFilter, rangeArgs } from './frames.js';
import { roundSeconds } from './time.js';
import { runFfmpeg, type MediaTools } from './tools.js';

export interface ContactSheetOptions {
  /** Length in seconds of the range to cover (required to space tiles evenly). */
  duration: number;
  from?: number;
  /** Number of tiles; frames are sampled evenly across the range. */
  tiles?: number;
  columns?: number;
  tileWidth?: number;
}

export interface ContactSheetLayout {
  tiles: number;
  columns: number;
  rows: number;
  /** Sampling rate that spreads `tiles` frames evenly across the range. */
  fps: number;
}

export function contactSheetLayout(duration: number, tiles = 36, columns = 6): ContactSheetLayout {
  const count = Math.max(1, Math.floor(tiles));
  const cols = Math.max(1, Math.min(columns, count));
  return { tiles: count, columns: cols, rows: Math.ceil(count / cols), fps: roundSeconds(count / duration, 6) };
}

/** 1-based grid position for a 0-based tile index in left-to-right, top-to-bottom order. */
export function gridPosition(index: number, columns: number): { row: number; col: number } {
  const cols = Math.max(1, Math.floor(columns));
  return { row: Math.floor(index / cols) + 1, col: (index % cols) + 1 };
}

/** Writes a single JPG grid of evenly spaced frames, in time order left-to-right, top-to-bottom. */
export async function buildContactSheet(
  tools: MediaTools,
  input: string,
  output: string,
  options: ContactSheetOptions,
): Promise<ContactSheetLayout> {
  const layout = contactSheetLayout(options.duration, options.tiles, options.columns);
  await mkdir(path.dirname(output), { recursive: true });
  const from = options.from ?? 0;
  await runFfmpeg(
    tools,
    [
      ...rangeArgs(options.from, options.from === undefined ? undefined : from + options.duration),
      '-i', input,
      '-map', '0:v:0',
      '-an',
      '-vf', `${fpsFilter(layout.fps)},scale=${options.tileWidth ?? 320}:-2,tile=${layout.columns}x${layout.rows}:padding=4:margin=4`,
      '-frames:v', '1',
      '-update', '1',
      '-q:v', '3',
      output,
    ],
    'building the contact sheet',
  );
  return layout;
}

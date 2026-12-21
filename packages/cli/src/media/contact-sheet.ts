import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fpsFilter, rangeArgs } from './frames.js';
import { roundSeconds } from './time.js';
import { escapeImagePattern, runFfmpeg, type MediaTools } from './tools.js';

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

export interface FastSeekSheetOptions {
  timestamps: readonly number[];
  columns?: number;
  tileWidth?: number;
  concurrency?: number;
}

/**
 * Builds a contact sheet by issuing input-side fast `-ss <t> -i <video> -frames:v 1` seeks for
 * each timestamp (orders of magnitude faster than sequential decoding on multi-hour footage).
 * Temp frame files are always removed in `finally`.
 */
export async function buildFastSeekContactSheet(
  tools: MediaTools,
  input: string,
  output: string,
  options: FastSeekSheetOptions,
): Promise<ContactSheetLayout> {
  const count = options.timestamps.length;
  const cols = Math.max(1, Math.min(options.columns ?? 6, Math.max(1, count)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const tileWidth = options.tileWidth ?? 320;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8));

  const outDir = path.dirname(output);
  await mkdir(outDir, { recursive: true });
  const tempDir = path.join(outDir, `.fast-seek-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  try {
    let cursor = 0;
    const worker = async () => {
      while (cursor < count) {
        const index = cursor;
        cursor += 1;
        const ts = options.timestamps[index] as number;
        const frameFile = path.join(tempDir, `${String(index + 1).padStart(6, '0')}.jpg`);
        await runFfmpeg(
          tools,
          [
            '-ss', String(roundSeconds(Math.max(0, ts), 3)),
            '-i', input,
            '-map', '0:v:0',
            '-an',
            '-frames:v', '1',
            '-vf', `scale=${tileWidth}:-2`,
            '-q:v', '3',
            frameFile,
          ],
          `seeking tile ${index + 1}/${count}`,
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, count) }, () => worker()));

    await runFfmpeg(
      tools,
      [
        '-start_number', '1',
        '-i', path.join(escapeImagePattern(tempDir), '%06d.jpg'),
        '-vf', `tile=${cols}x${rows}:padding=4:margin=4`,
        '-frames:v', '1',
        '-update', '1',
        '-q:v', '3',
        output,
      ],
      'stitching fast-seek contact sheet',
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const first = options.timestamps[0] ?? 0;
  const last = options.timestamps.at(-1) ?? first;
  const duration = Math.max(0.001, last - first);
  return {
    tiles: count,
    columns: cols,
    rows,
    fps: count <= 1 ? 0 : roundSeconds((count - 1) / duration, 6),
  };
}

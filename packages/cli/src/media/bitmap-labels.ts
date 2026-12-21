import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError } from '../errors.js';
import { runFfmpeg, type MediaTools } from './tools.js';

/** Crisp 5x7 monochrome bitmap font for zero-dependency timestamp badges. */
const FONT_5X7: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  s: ['00000', '00000', '01111', '10000', '01110', '00001', '11110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

const GLYPH_W = 5;
const GLYPH_H = 7;

export interface TileLabelBadge {
  /** Top-left pixel X of the badge within the sheet image. */
  x: number;
  /** Top-left pixel Y of the badge within the sheet image. */
  y: number;
  text: string;
}

export interface GridGeometry {
  cols: number;
  rows: number;
  padding: number;
  margin: number;
}

/** Formats seconds for compact contact-sheet badges: `MM:SS.d`, or `HH:MM:SS` for >= 1 hour. */
export function formatBadgeTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (safe >= 3600) {
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = Math.floor(safe % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const totalTenths = Math.round(safe * 10);
  const m = Math.floor(totalTenths / 600);
  const s = Math.floor((totalTenths % 600) / 10);
  const tenth = totalTenths % 10;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenth}`;
}

/** Formats high-fps zoom frame badges with millisecond precision (`MM:SS.mmm` or `SS.mmm`). */
export function formatZoomBadgeTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (safe >= 60) {
    const m = Math.floor(safe / 60);
    const rem = (safe % 60).toFixed(2).padStart(5, '0');
    return `${String(m).padStart(2, '0')}:${rem}`;
  }
  return `${safe.toFixed(3)}s`;
}

/** Computes top-left pixel coordinates of tile `index` inside a rendered ffmpeg `tile` sheet. */
export function tileBadgeOrigin(
  sheetWidth: number,
  sheetHeight: number,
  grid: GridGeometry,
  index: number,
  inset = 4,
): { x: number; y: number } {
  const col = index % grid.cols;
  const row = Math.floor(index / grid.cols);
  const tileW = (sheetWidth - 2 * grid.margin - (grid.cols - 1) * grid.padding) / grid.cols;
  const tileH = (sheetHeight - 2 * grid.margin - (grid.rows - 1) * grid.padding) / grid.rows;
  return {
    x: Math.round(grid.margin + col * (tileW + grid.padding) + inset),
    y: Math.round(grid.margin + row * (tileH + grid.padding) + inset),
  };
}

/**
 * Stamps high-contrast white bitmap text on dark semi-opaque pills directly onto a packed
 * `rgb24` buffer. Pure JS with zero native font dependencies.
 */
export function stampLabelBadges(
  rgb: Uint8Array,
  width: number,
  height: number,
  badges: readonly TileLabelBadge[],
  scale = 1,
): void {
  const s = Math.max(1, Math.floor(scale));
  const padX = 2 * s;
  const padY = 2 * s;
  const charAdvance = (GLYPH_W + 1) * s;

  for (const badge of badges) {
    const text = badge.text;
    if (!text) continue;
    const textW = text.length * charAdvance - s;
    const boxW = textW + padX * 2;
    const boxH = GLYPH_H * s + padY * 2;

    // 1. Dark semi-opaque pill background (alpha = 0.72)
    const x0 = Math.max(0, badge.x);
    const y0 = Math.max(0, badge.y);
    const x1 = Math.min(width, badge.x + boxW);
    const y1 = Math.min(height, badge.y + boxH);
    for (let y = y0; y < y1; y += 1) {
      const rowOffset = y * width * 3;
      for (let x = x0; x < x1; x += 1) {
        const idx = rowOffset + x * 3;
        rgb[idx] = Math.round((rgb[idx] ?? 0) * 0.28);
        rgb[idx + 1] = Math.round((rgb[idx + 1] ?? 0) * 0.28);
        rgb[idx + 2] = Math.round((rgb[idx + 2] ?? 0) * 0.28);
      }
    }

    // 2. Crisp white bitmap glyphs
    for (let c = 0; c < text.length; c += 1) {
      const glyph = FONT_5X7[text[c] as string] ?? FONT_5X7[' '];
      const gx = badge.x + padX + c * charAdvance;
      const gy = badge.y + padY;
      for (let r = 0; r < GLYPH_H; r += 1) {
        const pattern = glyph?.[r] ?? '';
        for (let k = 0; k < GLYPH_W; k += 1) {
          if (pattern[k] !== '1') continue;
          for (let sy = 0; sy < s; sy += 1) {
            const py = gy + r * s + sy;
            if (py < 0 || py >= height) continue;
            const rowOffset = py * width * 3;
            for (let sx = 0; sx < s; sx += 1) {
              const px = gx + k * s + sx;
              if (px < 0 || px >= width) continue;
              const idx = rowOffset + px * 3;
              rgb[idx] = 255;
              rgb[idx + 1] = 255;
              rgb[idx + 2] = 255;
            }
          }
        }
      }
    }
  }
}

async function probeImageSize(tools: MediaTools, imagePath: string): Promise<{ width: number; height: number }> {
  const result = await tools.exec(tools.ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'json',
    imagePath,
  ]);
  if (result.exitCode !== 0) {
    throw new BayaanError(`Could not read image dimensions for "${imagePath}".`);
  }
  const parsed = JSON.parse(result.stdout) as { streams?: { width?: number; height?: number }[] };
  const stream = parsed.streams?.[0];
  if (!stream?.width || !stream?.height) {
    throw new BayaanError(`Missing image dimensions for "${imagePath}".`);
  }
  return { width: stream.width, height: stream.height };
}

/**
 * Overlays bitmap timestamp badges onto an existing contact sheet JPEG using ffmpeg raw RGB I/O.
 * Replaces `imagePath` atomically and removes temp files on exit.
 */
export async function annotateSheetWithBitmapLabels(
  tools: MediaTools,
  imagePath: string,
  grid: GridGeometry,
  labels: readonly string[],
): Promise<void> {
  if (labels.length === 0) return;
  const { width, height } = await probeImageSize(tools, imagePath);
  const dir = path.dirname(imagePath);
  const stem = `${path.basename(imagePath, path.extname(imagePath))}.labels`;
  const rawPath = path.join(dir, `${stem}.rgb`);
  const outTemp = path.join(dir, `${stem}.jpg`);

  try {
    await runFfmpeg(
      tools,
      ['-i', imagePath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawPath],
      'decoding contact sheet for timestamp labels',
    );
    const rgb = new Uint8Array(await readFile(rawPath));
    const tileWidth = (width - 2 * grid.margin - (grid.cols - 1) * grid.padding) / grid.cols;
    const scale = tileWidth >= 260 ? 2 : 1;
    const badges = labels.map((text, index) => ({
      ...tileBadgeOrigin(width, height, grid, index),
      text,
    }));
    stampLabelBadges(rgb, width, height, badges, scale);
    await writeFile(rawPath, rgb);
    await runFfmpeg(
      tools,
      [
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        '-s', `${width}x${height}`,
        '-i', rawPath,
        '-frames:v', '1',
        '-update', '1',
        '-q:v', '3',
        outTemp,
      ],
      'encoding labelled contact sheet',
    );
    await rename(outTemp, imagePath);
  } finally {
    await rm(rawPath, { force: true }).catch(() => undefined);
    await rm(outTemp, { force: true }).catch(() => undefined);
  }
}

import { BayaanError } from '../errors.js';
import type { MediaTools } from '../media/tools.js';

/** Gain applied to the difference strip so subtle motion is visible; energy is measured before it. */
export const DIFF_STRIP_GAIN = 4;
const MAX_SHEET_WIDTH = 3840;

/** Even thumbnail width that keeps a tiled sheet within ~4K wide. */
export function zoomThumbWidth(cols: number): number {
  const width = Math.min(320, Math.max(96, Math.floor(MAX_SHEET_WIDTH / cols)));
  return width - (width % 2);
}

interface SheetLayout {
  cols: number;
  rows: number;
  thumbWidth: number;
}

/** Contact sheet of the zoomed frames, optionally labelled with the source timestamp of each frame. */
export function motionSheetFilter(layout: SheetLayout, labelOffsetSeconds: number | null): string {
  const parts = [`scale=${layout.thumbWidth}:-2`];
  if (labelOffsetSeconds !== null) {
    // Quotes protect the escaped colons of the %{pts:hms:offset} expansion from the option parser.
    parts.push(
      `drawtext=text='%{pts\\:hms\\:${labelOffsetSeconds}}':x=4:y=4:fontsize=14:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=2`,
    );
  }
  parts.push(`tile=${layout.cols}x${layout.rows}:padding=2:color=black`);
  return parts.join(',');
}

/**
 * Consecutive-frame absolute luma difference, tiled. Mean difference per pair is printed
 * (via signalstats YAVG) to the ffmpeg log before the visual gain is applied.
 */
export function diffStripFilter(layout: SheetLayout): string {
  return [
    'format=gray',
    'tblend=all_mode=difference',
    'signalstats',
    'metadata=mode=print:key=lavfi.signalstats.YAVG',
    `lut=c0='min(val*${DIFF_STRIP_GAIN},255)'`,
    `scale=${layout.thumbWidth}:-2`,
    `tile=${layout.cols}x${layout.rows}:padding=2:color=black`,
  ].join(',');
}

/**
 * Probes only the duration (seconds) of the first video stream. Lighter than `probeMedia`, which
 * also requires dimensions and a frame rate that zoom does not need.
 */
export async function probeZoomSource(tools: MediaTools, video: string): Promise<{ duration: number }> {
  const result = await tools.exec(tools.ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_type,duration:format=duration',
    '-of',
    'json',
    video,
  ]);
  if (result.exitCode !== 0) {
    throw new BayaanError(`Could not read "${video}" with ffprobe: ${result.stderr.trim() || `exit code ${result.exitCode}`}`);
  }
  let parsed: { streams?: { codec_type?: string; duration?: string }[]; format?: { duration?: string } };
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
  } catch {
    throw new BayaanError(`ffprobe returned unreadable output for "${video}".`);
  }
  const stream = parsed.streams?.find((s) => s.codec_type === 'video');
  if (!stream) throw new BayaanError(`"${video}" has no video stream.`);
  const duration = Number(parsed.format?.duration ?? stream.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new BayaanError(`Could not determine the duration of "${video}".`);
  }
  return { duration };
}

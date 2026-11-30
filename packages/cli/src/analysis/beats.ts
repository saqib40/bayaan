import { z } from 'zod';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';

export const BEAT_SAMPLE_RATE = 22050;
export const BEAT_WINDOW_SAMPLES = 512;
const RMS_KEY = 'lavfi.astats.Overall.RMS_level';

export const beatSchema = z.object({ time: z.number(), strength: z.number() });
export const beatsFileSchema = z.object({
  method: z.literal('energy-envelope'),
  audioStream: z.number().nullable(),
  windowSeconds: z.number(),
  bpm: z.number().nullable(),
  beats: z.array(beatSchema),
});

export type Beat = z.infer<typeof beatSchema>;
export type BeatsFile = z.infer<typeof beatsFileSchema>;

export interface EnvelopePoint {
  time: number;
  /** Linear RMS amplitude of the window (0 = silence, 1 = full scale). */
  level: number;
}

export interface OnsetOptions {
  /** Minimum spacing between onsets in seconds; the stronger of two close onsets wins. */
  minInterval?: number;
  /** Standard deviations above the mean energy rise an onset must exceed. */
  sensitivity?: number;
  /** Minimum energy rise relative to the loudest window, to ignore noise in steady audio. */
  minRise?: number;
}

/**
 * Converts `astats` RMS levels in dBFS (from `ametadata=print`) into a linear energy envelope.
 * Each point is placed at the centre of its analysis window (`windowSeconds` wide).
 */
export function parseEnvelope(text: string, windowSeconds = 0): EnvelopePoint[] {
  return parseMetadataPrint(text).map((frame) => {
    const db = Number(frame.values[RMS_KEY]);
    return { time: frame.ptsTime + windowSeconds / 2, level: Number.isFinite(db) ? 10 ** (db / 20) : 0 };
  });
}

/**
 * Picks onsets from an energy envelope: positive energy rises that are local maxima and stand out
 * from the overall distribution of rises, at least `minInterval` apart.
 */
export function pickOnsets(envelope: readonly EnvelopePoint[], options: OnsetOptions = {}): Beat[] {
  const { minInterval = 0.1, sensitivity = 1.5, minRise = 0.05 } = options;
  if (envelope.length === 0) return [];
  const rises = envelope.map((point, i) => Math.max(0, point.level - (envelope[i - 1]?.level ?? 0)));
  const maxLevel = Math.max(...envelope.map((point) => point.level));
  const maxRise = Math.max(...rises);
  if (maxLevel <= 0 || maxRise <= 0) return [];

  const mean = rises.reduce((sum, r) => sum + r, 0) / rises.length;
  const std = Math.sqrt(rises.reduce((sum, r) => sum + (r - mean) ** 2, 0) / rises.length);
  const threshold = Math.max(mean + sensitivity * std, minRise * maxLevel);

  const onsets: { time: number; rise: number }[] = [];
  rises.forEach((rise, i) => {
    const isPeak = rise > threshold && rise >= (rises[i - 1] ?? 0) && rise > (rises[i + 1] ?? 0);
    if (!isPeak) return;
    const time = (envelope[i] as EnvelopePoint).time;
    const last = onsets.at(-1);
    if (last && time - last.time < minInterval) {
      if (rise > last.rise) onsets[onsets.length - 1] = { time, rise };
      return;
    }
    onsets.push({ time, rise });
  });
  return onsets.map((onset) => ({ time: roundSeconds(onset.time), strength: roundSeconds(onset.rise / maxRise) }));
}

/** Tempo from the typical (near-median) inter-onset interval, folded into 60–200 BPM. Null with fewer than 3 onsets. */
export function estimateBpm(beats: readonly Beat[]): number | null {
  if (beats.length < 3) return null;
  const intervals = beats
    .slice(1)
    .map((beat, i) => beat.time - (beats[i] as Beat).time)
    .sort((a, b) => a - b);
  const median = intervals[Math.floor(intervals.length / 2)] as number;
  if (median <= 0) return null;
  // Average the intervals close to the median so window-quantization jitter cancels out.
  const typical = intervals.filter((interval) => Math.abs(interval - median) <= median * 0.25);
  let bpm = 60 / (typical.reduce((sum, interval) => sum + interval, 0) / typical.length);
  while (bpm < 60) bpm *= 2;
  while (bpm > 200) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

/** Detects audio onsets in the audio stream with the given ffprobe stream index; empty when null. */
export async function detectBeats(tools: MediaTools, input: string, audioStream: number | null): Promise<BeatsFile> {
  const windowSeconds = roundSeconds(BEAT_WINDOW_SAMPLES / BEAT_SAMPLE_RATE, 6);
  if (audioStream === null) {
    return { method: 'energy-envelope', audioStream: null, windowSeconds, bpm: null, beats: [] };
  }
  const result = await runFfmpeg(
    tools,
    [
      '-i', input,
      '-map', `0:${audioStream}`,
      '-vn',
      '-af',
      [
        'aformat=channel_layouts=mono',
        `aresample=${BEAT_SAMPLE_RATE}`,
        `asetnsamples=n=${BEAT_WINDOW_SAMPLES}:p=0`,
        'astats=metadata=1:reset=1',
        `ametadata=print:key=${RMS_KEY}:file=-`,
      ].join(','),
      '-f', 'null', '-',
    ],
    'detecting audio beats',
  );
  const beats = pickOnsets(parseEnvelope(result.stdout, windowSeconds));
  return beatsFileSchema.parse({
    method: 'energy-envelope',
    audioStream,
    windowSeconds,
    bpm: estimateBpm(beats),
    beats,
  });
}

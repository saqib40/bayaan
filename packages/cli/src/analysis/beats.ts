import { z } from 'zod';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';

export const BEAT_SAMPLE_RATE = 22050;
export const BEAT_WINDOW_SAMPLES = 512;
const RMS_KEY = 'lavfi.astats.Overall.RMS_level';

export const beatSchema = z.object({ time: z.number(), strength: z.number() });
export const audioSwellSchema = z.object({
  from: z.number(),
  to: z.number(),
  startLevel: z.number(),
  endLevel: z.number(),
  gainDb: z.number(),
});
export const audioSilenceSchema = z.object({
  from: z.number(),
  to: z.number(),
  duration: z.number(),
  /** True when silence follows non-silent audio (a dramatic silence drop rather than leading dead air). */
  dropAfterAudio: z.boolean(),
});
export const audioDynamicsSchema = z.object({
  peak: z.object({ time: z.number(), level: z.number() }).nullable(),
  swells: z.array(audioSwellSchema),
  silences: z.array(audioSilenceSchema),
});

export const beatsFileSchema = z.object({
  method: z.literal('energy-envelope'),
  audioStream: z.number().nullable(),
  windowSeconds: z.number(),
  bpm: z.number().nullable(),
  beats: z.array(beatSchema),
  dynamics: audioDynamicsSchema.optional(),
});

export type Beat = z.infer<typeof beatSchema>;
export type AudioSwell = z.infer<typeof audioSwellSchema>;
export type AudioSilence = z.infer<typeof audioSilenceSchema>;
export type AudioDynamics = z.infer<typeof audioDynamicsSchema>;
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

const DYNAMICS_BIN_SECONDS = 0.25;
const MIN_SWELL_SECONDS = 0.75;
const MIN_SWELL_RATIO = 1.8;
const MIN_SILENCE_SECONDS = 0.4;

/**
 * Summarizes narrative dynamics from a linear RMS envelope: global peak timestamp, sustained
 * energy swells (>=0.75s, >=1.8x rise), and prolonged silences (>=0.4s near floor).
 */
export function analyzeAudioDynamics(envelope: readonly EnvelopePoint[], windowSeconds = 0): AudioDynamics {
  if (envelope.length === 0) return { peak: null, swells: [], silences: [] };

  let peakPoint = envelope[0] as EnvelopePoint;
  for (const point of envelope) {
    if (point.level > peakPoint.level) peakPoint = point;
  }
  const peakLevel = peakPoint.level;
  if (peakLevel <= 0) return { peak: null, swells: [], silences: [] };

  const peak = { time: roundSeconds(peakPoint.time), level: roundSeconds(peakLevel, 4) };
  const startTime = Math.max(0, (envelope[0] as EnvelopePoint).time - windowSeconds / 2);
  const endTime = (envelope.at(-1) as EnvelopePoint).time + windowSeconds / 2;
  const binCount = Math.max(1, Math.ceil((endTime - startTime) / DYNAMICS_BIN_SECONDS));

  const sums = new Float64Array(binCount);
  const counts = new Uint32Array(binCount);
  for (const point of envelope) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((point.time - startTime) / DYNAMICS_BIN_SECONDS)));
    sums[idx] = (sums[idx] ?? 0) + point.level;
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  const bins = Array.from({ length: binCount }, (_, idx) => {
    const count = counts[idx] ?? 0;
    return {
      from: roundSeconds(startTime + idx * DYNAMICS_BIN_SECONDS),
      to: roundSeconds(Math.min(endTime, startTime + (idx + 1) * DYNAMICS_BIN_SECONDS)),
      level: count > 0 ? (sums[idx] ?? 0) / count : 0,
    };
  });

  const silenceFloor = Math.max(1e-4, peakLevel * 0.03);
  const silences: AudioSilence[] = [];
  let silenceStart = -1;
  let hadAudioBefore = false;
  for (let i = 0; i <= bins.length; i += 1) {
    const bin = bins[i];
    const isSilent = bin !== undefined && bin.level <= silenceFloor;
    if (isSilent) {
      if (silenceStart === -1) silenceStart = i;
      continue;
    }
    if (silenceStart !== -1) {
      const from = (bins[silenceStart] as (typeof bins)[number]).from;
      const to = (bins[i - 1] as (typeof bins)[number]).to;
      const duration = roundSeconds(to - from);
      if (duration >= MIN_SILENCE_SECONDS) {
        silences.push({ from, to, duration, dropAfterAudio: hadAudioBefore });
      }
      silenceStart = -1;
    }
    if (bin && bin.level > silenceFloor) hadAudioBefore = true;
  }

  const swells: AudioSwell[] = [];
  let runStart = 0;
  for (let i = 1; i <= bins.length; i += 1) {
    const prev = bins[i - 1] as (typeof bins)[number];
    const curr = bins[i];
    const rising = curr !== undefined && curr.level >= prev.level * 0.92;
    if (rising) continue;

    const first = bins[runStart] as (typeof bins)[number];
    const last = prev;
    const duration = last.to - first.from;
    const base = Math.max(first.level, peakLevel * 0.02);
    if (duration >= MIN_SWELL_SECONDS && last.level >= peakLevel * 0.08 && last.level / base >= MIN_SWELL_RATIO) {
      const gainDb = roundSeconds(20 * Math.log10(last.level / base), 1);
      swells.push({
        from: first.from,
        to: last.to,
        startLevel: roundSeconds(first.level, 4),
        endLevel: roundSeconds(last.level, 4),
        gainDb,
      });
    }
    runStart = i;
  }

  return { peak, swells, silences };
}

/** Detects audio onsets and narrative dynamics in the audio stream with the given ffprobe stream index. */
export async function detectBeats(tools: MediaTools, input: string, audioStream: number | null): Promise<BeatsFile> {
  const windowSeconds = roundSeconds(BEAT_WINDOW_SAMPLES / BEAT_SAMPLE_RATE, 6);
  if (audioStream === null) {
    return {
      method: 'energy-envelope',
      audioStream: null,
      windowSeconds,
      bpm: null,
      beats: [],
      dynamics: { peak: null, swells: [], silences: [] },
    };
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
  const envelope = parseEnvelope(result.stdout, windowSeconds);
  const beats = pickOnsets(envelope);
  const dynamics = analyzeAudioDynamics(envelope, windowSeconds);
  return beatsFileSchema.parse({
    method: 'energy-envelope',
    audioStream,
    windowSeconds,
    bpm: estimateBpm(beats),
    beats,
    dynamics,
  });
}

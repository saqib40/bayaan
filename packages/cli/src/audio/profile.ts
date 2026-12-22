import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { detectBeats } from '../analysis/beats.js';
import { BayaanError } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe } from '../ffmpeg/resolve.js';
import { exec } from '../ffmpeg/run.js';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import { displayPath } from '../workspace.js';

const rangeSchema = z.object({ from: z.number().nonnegative(), to: z.number().positive() });
const windowSchema = rangeSchema.extend({ rmsDb: z.number(), peakDb: z.number() });
const sectionSchema = z.object({
  start: z.number().nonnegative(),
  end: z.number().positive(),
  avgDb: z.number(),
  label: z.enum(['intro', 'buildup', 'drop', 'breakdown', 'climax']),
});

export const audioProfileSchema = z.object({
  ok: z.literal(true),
  track: z.string(),
  durationSeconds: z.number().positive(),
  windowSeconds: z.number().positive(),
  bpm: z.number().nullable(),
  rmsDb: z.number(),
  peakDb: z.number(),
  curve: z.array(windowSchema),
  sections: z.array(sectionSchema),
});

export type AudioProfile = z.infer<typeof audioProfileSchema>;
type Section = z.infer<typeof sectionSchema>;

// dBFS silence is -Infinity, which cannot be represented in JSON.
const FLOOR_DB = -96;
const reportDb = (db: number) => roundSeconds(Math.max(FLOOR_DB, db), 2);

/** Energy-based editing suggestions, not an inferred musical score. Merge consecutive like ranges. */
export function suggestSections(curve: readonly z.infer<typeof windowSchema>[]): Section[] {
  if (!curve.length) return [];
  const loudest = curve.reduce((best, point) => point.rmsDb > best.rmsDb ? point : best);
  if (loudest.rmsDb <= FLOOR_DB) return [];
  const hasContrast = curve.some((point) => loudest.rmsDb - point.rmsDb >= 3);

  const sections: Section[] = [];
  let powerSeconds = 0;
  for (const [i, point] of curve.entries()) {
    const previous = curve[i - 1];
    const last = sections.at(-1);
    let label = last?.label ?? 'intro';
    if (previous) {
      const change = point.rmsDb - previous.rmsDb;
      const next = curve[i + 1];
      // A drop is an abrupt arrival at high energy, a breakdown is the reverse.
      if (point === loudest && hasContrast) label = 'climax';
      else if (change <= -6) label = 'breakdown';
      else if (change >= 6 && (!next || next.rmsDb <= point.rmsDb + 1)) label = 'drop';
      else if (change >= 1) label = 'buildup';
    }
    const energy = (point.to - point.from) * 10 ** (point.rmsDb / 10);
    if (last?.label === label) {
      powerSeconds += energy;
      last.end = point.to;
      last.avgDb = reportDb(10 * Math.log10(powerSeconds / (last.end - last.start)));
    } else {
      powerSeconds = energy;
      sections.push({ label, start: point.from, end: point.to, avgDb: point.rmsDb });
    }
  }
  return sections;
}

function measureLevels(metadata: string, sampleRate: number) {
  const curve: AudioProfile['curve'] = [];
  let totalSamples = 0;
  let totalPower = 0;
  let peak = -Infinity;
  for (const { values } of parseMetadataPrint(metadata)) {
    const samples = Number(values['lavfi.astats.Overall.Number_of_samples']);
    const rmsDb = values['lavfi.astats.Overall.RMS_level'];
    const peakDb = values['lavfi.astats.Overall.Peak_level'];
    const rms = rmsDb === '-inf' ? -Infinity : Number(rmsDb);
    const max = peakDb === '-inf' ? -Infinity : Number(peakDb);
    if (!Number.isSafeInteger(samples) || samples <= 0 || Number.isNaN(rms) || Number.isNaN(max)) {
      throw new BayaanError('ffmpeg returned invalid audio statistics.');
    }
    // Average powers, not dB values, weighting a partial final window by its real sample count.
    const from = roundSeconds(totalSamples / sampleRate, 6);
    totalSamples += samples;
    totalPower += samples * 10 ** (rms / 10);
    peak = Math.max(peak, max);
    curve.push({ from, to: roundSeconds(totalSamples / sampleRate, 6), rmsDb: reportDb(rms), peakDb: reportDb(max) });
  }
  if (!totalSamples) throw new BayaanError('No audio samples found in the track.');
  return {
    durationSeconds: roundSeconds(totalSamples / sampleRate, 6),
    rmsDb: reportDb(10 * Math.log10(totalPower / totalSamples)),
    peakDb: reportDb(peak),
    curve,
    sections: suggestSections(curve),
  };
}

/** Profile the first audio stream at its native sample rate and channel layout, entirely offline. */
export async function profileAudio(track: string, windowSeconds = 10): Promise<AudioProfile> {
  if (!Number.isFinite(windowSeconds) || windowSeconds < 0.1 || windowSeconds > 60) {
    throw new BayaanError('Audio window must be between 0.1 and 60 seconds.');
  }
  const file = path.resolve(track);
  if (!(await stat(file).catch(() => null))?.isFile()) {
    throw new BayaanError(`Local audio file not found: ${track}`);
  }
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
  const tools: MediaTools = {
    ffmpeg: ffmpeg.path,
    ffprobe: ffprobe.path,
    // Also disallow network reads through local playlists or container references.
    exec: (bin, args, opts) => exec(bin, ['-protocol_whitelist', 'file', ...args], opts),
  };
  const probe = await tools.exec(tools.ffprobe, [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index,sample_rate', '-of', 'json', file,
  ]);
  if (probe.exitCode !== 0) throw new BayaanError(`Could not probe audio: ${probe.stderr.trim()}`);
  const stream = z.object({ index: z.number().int(), sample_rate: z.coerce.number().int().positive() })
    .safeParse(JSON.parse(probe.stdout).streams?.[0]);
  if (!stream.success) throw new BayaanError('No usable audio stream found in the track.');
  const { index, sample_rate: sampleRate } = stream.data;
  const samples = Math.round(windowSeconds * sampleRate);
  const { stdout } = await runFfmpeg(tools, [
    '-i', file, '-map', `0:${index}`, '-vn',
    '-af', `asetnsamples=n=${samples}:p=0,astats=metadata=1:reset=1,ametadata=print:file=-`,
    '-f', 'null', '-',
  ], 'profiling audio levels');
  const levels = measureLevels(stdout, sampleRate);
  const { bpm } = await detectBeats(tools, file, index);
  return audioProfileSchema.parse({ ok: true, track: displayPath(file), windowSeconds, bpm, ...levels });
}

import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { licenseSchema } from './licenses.js';
import type { AudioTimeline } from './timeline.js';

const defaults = { sub_hit: 0.65, riser: 1.5, whoosh: 0.25, ui_pop: 0.12, tick: 0.035 };
const seconds = z.number().positive().max(3600);
const nonNegSeconds = z.number().min(0).max(3600);
const pan = z.number().min(-1).max(1);
const synthEffect = {
  type: z.enum(['sub_hit', 'riser', 'whoosh', 'ui_pop', 'tick']),
  gain: z.number().min(0).max(16).optional(),
  durationS: seconds.optional(),
  pan: pan.optional(),
};
const sampleEffect = {
  src: z.string().trim().min(1),
  srcStartS: nonNegSeconds.optional(),
  durationS: seconds.optional(),
  fadeInS: nonNegSeconds.optional(),
  fadeOutS: nonNegSeconds.optional(),
  gain: z.number().min(0).max(16).optional(),
  pan: pan.optional(),
  license: licenseSchema.optional(),
};
const anchor = z.string().regex(/^\S+\.(start|end)$/, 'Expected id.start or id.end');

export const sfxSchema = z.union([
  z.strictObject({ ...synthEffect, at: anchor, offsetS: z.number().optional() }),
  z.strictObject({ ...synthEffect, before: anchor, offsetS: z.number().negative().optional() }),
  z.strictObject({ ...synthEffect, during: z.string().regex(/^\S+$/), everyS: seconds.optional() }),
  z.strictObject({ ...sampleEffect, at: anchor, offsetS: z.number().optional() }),
  z.strictObject({ ...sampleEffect, before: anchor, offsetS: z.number().negative().optional() }),
  z.strictObject({ ...sampleEffect, during: z.string().regex(/^\S+$/), everyS: seconds.optional() }),
]);
export type SfxCue = z.infer<typeof sfxSchema>;
export type SampleSfxCue = Extract<SfxCue, { src: string }>;
export type SynthSfxCue = Extract<SfxCue, { type: string }>;

export function isSampleSfxCue(cue: SfxCue): cue is SampleSfxCue {
  return 'src' in cue;
}

export type SampleLoader = (request: { src: string; srcStartS: number; maxSamples: number }) => Promise<Float32Array>;

function panGains(panValue: number): [number, number] {
  const p = Math.max(-1, Math.min(1, panValue));
  return [
    p <= 0 ? 1 : Math.cos(p * Math.PI / 2),
    p >= 0 ? 1 : Math.cos(-p * Math.PI / 2),
  ];
}

/** Mix one voice. Phase, envelopes and noise are local to the hit, never the timeline position. */
function synthesize(
  output: Float32Array, start: number, length: number, sampleRate: number, cue: SynthSfxCue, seed: number,
  channels: 1 | 2,
) {
  const radians = 2 * Math.PI / sampleRate;
  const gain = cue.gain ?? 1;
  const [gainL, gainR] = channels === 2 ? panGains(cue.pan ?? 0) : [1, 1];
  let phase = 0;
  let fast = 0;
  let slow = 0;
  // Difference of two low-pass filters gives a band of air without DC or broadband hiss.
  const high = 1 - Math.exp(-radians * 4300);
  const low = 1 - Math.exp(-radians * 450);

  for (let i = 0; i < length; i++) {
    const x = (i + 0.5) / length;
    const t = (i + 0.5) / sampleRate;
    const edge = Math.min(1, t / 0.001, (length - i - 0.5) / (0.004 * sampleRate));
    let value: number;
    switch (cue.type) {
      case 'sub_hit':
        phase += radians * (45 + 110 * Math.exp(-30 * x));
        value = 0.8 * Math.sin(phase) * Math.exp(-4 * x) + 0.15 * Math.sin(2 * Math.PI * 720 * t) * Math.exp(-230 * t);
        break;
      case 'riser':
      case 'whoosh': {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const noise = seed / 2 ** 31 - 1;
        fast += high * (noise - fast);
        slow += low * (noise - slow);
        const band = fast - slow;
        if (cue.type === 'riser') {
          phase += radians * (150 + 1150 * x * x);
          value = x * (0.55 * band + 0.24 * Math.sin(phase) + 0.1 * Math.sin(2 * phase));
        } else {
          value = band * Math.sin(Math.PI * x) ** 2;
        }
        break;
      }
      case 'ui_pop':
        phase += radians * (650 + 400 * (1 - Math.exp(-12 * x)));
        value = (0.65 * Math.sin(phase) + 0.2 * Math.sin(2 * phase)) * Math.exp(-5 * x);
        break;
      case 'tick':
        value = 0.8 * Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-8 * x);
        break;
    }
    const sample = gain * edge * value;
    if (channels === 1) {
      output[start + i] = output[start + i]! + sample;
    } else {
      const dst = (start + i) * 2;
      output[dst] = output[dst]! + sample * gainL;
      output[dst + 1] = output[dst + 1]! + sample * gainR;
    }
  }
}

function mixSampleHit(
  output: Float32Array, start: number, length: number, sampleRate: number, clip: Float32Array, cue: SampleSfxCue,
  truncated: boolean,
) {
  const gain = cue.gain ?? 1;
  const p = Math.max(-1, Math.min(1, cue.pan ?? 0));
  const [gainL, gainR] = panGains(p);
  // When panning stereo samples, gently fold the attenuated side into the target channel (unity-capped <= 1.0).
  const foldRtoL = p < 0 ? Math.min(0.5, -p * 0.5) : 0;
  const foldLtoR = p > 0 ? Math.min(0.5, p * 0.5) : 0;
  const scaleL = 1 / (gainL + foldRtoL);
  const scaleR = 1 / (gainR + foldLtoR);
  const normL = gainL + foldRtoL > 1 ? scaleL : 1;
  const normR = gainR + foldLtoR > 1 ? scaleR : 1;

  const microFade = Math.min(Math.round(0.003 * sampleRate), Math.floor(length / 4));
  const fadeIn = Math.max(Math.round((cue.fadeInS ?? 0) * sampleRate), (cue.srcStartS ?? 0) > 0 ? microFade : 0);
  const fadeOut = Math.max(Math.round((cue.fadeOutS ?? 0) * sampleRate), truncated ? microFade : 0);
  for (let i = 0; i < length; i++) {
    let env = 1;
    if (fadeIn > 0 && i < fadeIn) env *= 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / fadeIn);
    if (fadeOut > 0 && i >= length - fadeOut) {
      env *= 0.5 - 0.5 * Math.cos(Math.PI * (length - i - 0.5) / fadeOut);
    }
    const l = clip[i * 2]!;
    const r = clip[i * 2 + 1]!;
    const outL = (l * gainL + r * foldRtoL) * normL;
    const outR = (r * gainR + l * foldLtoR) * normR;
    const dst = (start + i) * 2;
    output[dst] = output[dst]! + outL * gain * env;
    output[dst + 1] = output[dst + 1]! + outR * gain * env;
  }
}

function resolveCuePlacement(cue: SfxCue, timeline: AudioTimeline, sampleRate: number, size: number) {
  const samples = (frame: number) => frame / timeline.fps * sampleRate;
  const during = 'during' in cue;
  const target = during ? cue.during : 'at' in cue ? cue.at : cue.before;
  const id = during ? target : target.slice(0, target.lastIndexOf('.'));
  const range = timeline.ranges.get(id);
  if (!range) throw new BayaanError(`Unknown SFX scene or act "${id}"`);
  const end = range.from + range.durationInFrames;
  const frame = !during && target.endsWith('.end') ? end : range.from;
  const offset = during ? 0 : cue.offsetS ?? ('before' in cue ? -0.1 : 0);
  const first = samples(frame) + offset * sampleRate;
  const limit = during ? Math.round(samples(end)) : size;
  const period = during && cue.everyS !== undefined ? cue.everyS * sampleRate : undefined;
  if (!Number.isFinite(first) || Math.round(first) < 0 || Math.round(first) >= limit || limit > size) {
    throw new BayaanError(`SFX at "${target}" starts outside the composition or an empty range`);
  }
  if (period !== undefined && period < 1) throw new BayaanError('SFX everyS must be at least one sample');
  return { during, target, first, limit, period };
}

/** Mono synth stem. Absolute frame boundaries and each repeat are rounded only once. */
export function renderSfx(cues: SfxCue[], timeline: AudioTimeline, sampleRate: number): Float32Array {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new BayaanError('Invalid SFX sample rate');
  const size = Math.round(timeline.durationInFrames / timeline.fps * sampleRate);
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 ** 28) {
    throw new BayaanError('Invalid or oversized SFX stem');
  }
  const output = new Float32Array(size);
  let work = 0;
  for (const input of cues) {
    const cue = sfxSchema.parse(input);
    if (isSampleSfxCue(cue)) {
      throw new BayaanError('Sample SFX cues require renderSfxStem() with a sample loader.');
    }
    const { during, first, limit, period } = resolveCuePlacement(cue, timeline, sampleRate, size);
    const fill = during && period === undefined && cue.durationS === undefined;
    const duration = Math.round((cue.durationS ?? defaults[cue.type]) * sampleRate);
    if (!fill && duration < 1) throw new BayaanError('SFX durationS must span at least one sample');
    for (let hit = 0; ; hit++) {
      const start = Math.round(first + hit * (period ?? 0));
      if (start >= limit) break;
      const length = fill ? limit - start : Math.min(duration, limit - start);
      // Bound total synthesis even for extremely dense overlapping repeats.
      work += length;
      if (work > 2 ** 29) throw new BayaanError('Too many overlapping SFX samples');
      synthesize(output, start, length, sampleRate, cue, 0x5eed + hit, 1);
      if (period === undefined) break;
    }
  }
  return output;
}

/**
 * Renders mixed SFX stem supporting both synthesized primitives and real audio samples.
 * Stays mono (channels=1) when all cues are unpanned synth primitives, preserving exact mono parity;
 * upgrades to interleaved stereo (channels=2) when any sample cue or non-zero pan is used.
 */
export async function renderSfxStem(
  cues: SfxCue[],
  timeline: AudioTimeline,
  sampleRate: number,
  loadSample?: SampleLoader,
): Promise<{ pcm: Float32Array; channels: 1 | 2 }> {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new BayaanError('Invalid SFX sample rate');
  const size = Math.round(timeline.durationInFrames / timeline.fps * sampleRate);
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 ** 28) {
    throw new BayaanError('Invalid or oversized SFX stem');
  }
  const parsed = cues.map((input) => sfxSchema.parse(input));
  const channels: 1 | 2 = parsed.some((cue) => isSampleSfxCue(cue) || (cue.pan !== undefined && cue.pan !== 0)) ? 2 : 1;
  const output = new Float32Array(size * channels);
  // Pre-compute max frames needed per (src, srcStartS) so repeated placements of the same sample decode only once.
  const placements = parsed.map((cue) => ({ cue, place: resolveCuePlacement(cue, timeline, sampleRate, size) }));
  const maxFramesBySample = new Map<string, number>();
  for (const { cue, place } of placements) {
    if (!isSampleSfxCue(cue)) continue;
    const srcStartS = cue.srcStartS ?? 0;
    const requestedDuration = cue.durationS !== undefined ? Math.round(cue.durationS * sampleRate) : undefined;
    if (requestedDuration !== undefined && requestedDuration < 1) {
      throw new BayaanError('SFX durationS must span at least one sample');
    }
    const needed = requestedDuration ?? Math.max(1, place.limit - Math.round(place.first));
    const key = `${cue.src}\0${srcStartS}`;
    maxFramesBySample.set(key, Math.max(maxFramesBySample.get(key) ?? 0, needed));
  }

  const sampleCache = new Map<string, Float32Array>();
  let work = 0;

  for (const { cue, place } of placements) {
    const { during, first, limit, period } = place;
    const fill = during && period === undefined && cue.durationS === undefined;
    if (isSampleSfxCue(cue)) {
      if (!loadSample) throw new BayaanError(`Cannot decode SFX sample "${cue.src}" without a sample loader.`);
      const srcStartS = cue.srcStartS ?? 0;
      const requestedDuration = cue.durationS !== undefined ? Math.round(cue.durationS * sampleRate) : undefined;
      const key = `${cue.src}\0${srcStartS}`;
      let clip = sampleCache.get(key);
      if (!clip) {
        // Request +1 extra sample so clipFrames > length accurately detects truncation vs natural EOF.
        const maxSamples = (maxFramesBySample.get(key) ?? 1) + 1;
        clip = await loadSample({ src: cue.src, srcStartS, maxSamples });
        if (clip.length < 2) throw new BayaanError(`SFX sample "${cue.src}" produced no audio at offset ${srcStartS}s.`);
        sampleCache.set(key, clip);
      }
      const clipFrames = Math.floor(clip.length / 2);
      for (let hit = 0; ; hit++) {
        const start = Math.round(first + hit * (period ?? 0));
        if (start >= limit) break;
        const cap = fill ? limit - start : Math.min(requestedDuration ?? clipFrames, limit - start);
        const length = Math.min(clipFrames, cap);
        if (length < 1) break;
        work += length;
        if (work > 2 ** 29) throw new BayaanError('Too many overlapping SFX samples');
        mixSampleHit(output, start, length, sampleRate, clip, cue, length < clipFrames);
        if (period === undefined) break;
      }
      continue;
    }

    const duration = Math.round((cue.durationS ?? defaults[cue.type]) * sampleRate);
    if (!fill && duration < 1) throw new BayaanError('SFX durationS must span at least one sample');
    for (let hit = 0; ; hit++) {
      const start = Math.round(first + hit * (period ?? 0));
      if (start >= limit) break;
      const length = fill ? limit - start : Math.min(duration, limit - start);
      work += length;
      if (work > 2 ** 29) throw new BayaanError('Too many overlapping SFX samples');
      synthesize(output, start, length, sampleRate, cue, 0x5eed + hit, channels);
      if (period === undefined) break;
    }
  }
  return { pcm: output, channels };
}

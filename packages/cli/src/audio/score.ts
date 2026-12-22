import { z } from 'zod';
import { BayaanError } from '../errors.js';
import type { AudioTimeline } from './timeline.js';
import { sourceDurationsSchema } from './voice-alignment.js';

export const RATE = 48000;
const seconds = z.number().min(0).max(3600);
const cutoff = z.number().min(20).max(20000);
export const sectionSchema = z.strictObject({
  act: z.string().min(1),
  mode: z.enum(['music', 'silence']).default('music'),
  srcStart: seconds.default(0),
  gain: z.number().min(0).max(16).default(1),
  lowpassHz: cutoff.optional(),
  fadeIn: seconds.default(0),
  fadeOut: seconds.default(0),
  crossfade: seconds.default(0),
  hardCutEnd: seconds.default(0),
});
export const duckingSchema = z.strictObject({
  under: z.array(z.string().min(1)).min(1),
  sourceDurations: sourceDurationsSchema.optional(),
  amountDb: z.number().min(-60).max(0).default(-6),
  thresholdDb: z.number().min(-90).max(0).default(-40),
  lowpassHz: cutoff.optional(),
});

const samples = (seconds: number) => Math.round(seconds * RATE);

/** Resolve absolute frame edges before subtraction, avoiding cumulative drift at fractional fps. */
export function planScore(timeline: AudioTimeline, sections: z.infer<typeof sectionSchema>[]) {
  const plan = sections.map(section => {
    const range = timeline.ranges.get(section.act);
    if (!range) throw new BayaanError(`Unknown music scene or act "${section.act}".`);
    const start = samples(range.from / timeline.fps);
    const end = samples((range.from + range.durationInFrames) / timeline.fps);
    const stop = end - samples(section.hardCutEnd);
    const fadeIn = samples(section.fadeIn);
    const fadeOut = samples(section.fadeOut);
    const crossfade = samples(section.crossfade);
    if (stop <= start || Math.max(fadeIn, crossfade) + fadeOut > stop - start) {
      throw new BayaanError(`Fades or hardCutEnd exceed "${section.act}".`);
    }
    return { ...section, start, stop, end, fadeIn, fadeOut, crossfade, tail: 0 };
  }).sort((a, b) => a.start - b.start);

  for (const [i, item] of plan.entries()) {
    const prev = plan[i - 1];
    if (prev && item.start < prev.end) throw new BayaanError(`Overlapping sections: ${prev.act}, ${item.act}.`);
    if (item.crossfade) {
      if (!prev || prev.stop !== item.start || prev.mode === 'silence' || item.mode === 'silence' ||
          prev.fadeOut || item.fadeIn) {
        throw new BayaanError(`Crossfade into "${item.act}" requires adjacent music without boundary fades.`);
      }
      // The outgoing clip plays a source handle beyond the edit, never moving the next anchor.
      prev.tail = item.crossfade;
    }
  }
  return plan;
}

/** Interleaved stereo. The incoming and outgoing crossfade gains sum to one. */
export function addSection(bed: Float32Array, clip: Float32Array, item: ReturnType<typeof planScore>[number]) {
  const length = item.stop - item.start;
  if (clip.length < (length + item.tail) * 2) {
    throw new BayaanError(`Music for "${item.act}" runs past EOF (including any crossfade).`);
  }
  const ramp = item.crossfade || item.fadeIn;
  for (let i = 0; i < length + item.tail; i++) {
    let gain = item.gain;
    if (i < ramp) gain *= i / ramp;
    if (i >= length) gain *= 1 - (i - length) / item.tail;
    else if (i >= length - item.fadeOut) gain *= (length - i - 1) / item.fadeOut;
    for (let channel = 0; channel < 2; channel++) {
      const dst = (i + item.start) * 2 + channel;
      bed[dst] = bed[dst]! + clip[i * 2 + channel]! * gain;
    }
  }
}

/** Detect speech activity in 10 ms windows. Smooth gain and lowpass blend independently
 * of the audio waveform so that zero crossings do not pump the music. */
export function duckMusic(bed: Float32Array, voice: Float32Array, options: z.infer<typeof duckingSchema>) {
  const block = 2 * RATE / 100;
  const threshold = 10 ** (options.thresholdDb / 10);
  const attenuation = 1 - 10 ** (options.amountDb / 20);
  const lowpass = options.lowpassHz ? 1 - Math.exp(-2 * Math.PI * options.lowpassHz / RATE) : 1;
  const filtered = [0, 0];
  let envelope = 0, voiceEnergy = 0, musicEnergy = 0, active = 0;
  for (let start = 0; start < voice.length; start += block) {
    const end = Math.min(voice.length, start + block);
    let energy = 0;
    for (let i = start; i < end; i++) energy += voice[i]! ** 2;
    const speaking = energy / (end - start) >= threshold;
    if (speaking) {
      active += end - start;
      voiceEnergy += energy;
    }
    const target = speaking ? 1 : 0;
    const smoothing = 1 - Math.exp(-1 / (RATE * (speaking ? 0.005 : 0.12)));
    for (let i = start; i < end; i += 2) {
      envelope += (target - envelope) * smoothing;
      for (let ch = 0; ch < 2; ch++) {
        const dry = bed[i + ch]!;
        filtered[ch] = filtered[ch]! + lowpass * (dry - filtered[ch]!);
        const wet = dry + envelope * (filtered[ch]! - dry);
        bed[i + ch] = wet * (1 - attenuation * envelope);
        if (speaking) musicEnergy += bed[i + ch]! ** 2;
      }
    }
  }
  return {
    activeSeconds: active / (RATE * 2),
    voiceOverMusicDb: musicEnergy ? Math.round(100 * Math.log10(voiceEnergy / musicEnergy)) / 10 : null,
  };
}

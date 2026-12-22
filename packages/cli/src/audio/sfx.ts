import { z } from 'zod';
import { BayaanError } from '../errors.js';
import type { AudioTimeline } from './timeline.js';

const defaults = { sub_hit: 0.65, riser: 1.5, whoosh: 0.25, ui_pop: 0.12, tick: 0.035 };
const seconds = z.number().positive().max(3600);
const effect = {
  type: z.enum(['sub_hit', 'riser', 'whoosh', 'ui_pop', 'tick']),
  gain: z.number().min(0).max(16).optional(),
  durationS: seconds.optional(),
};
const anchor = z.string().regex(/^\S+\.(start|end)$/, 'Expected id.start or id.end');

export const sfxSchema = z.union([
  z.strictObject({ ...effect, at: anchor, offsetS: z.number().optional() }),
  z.strictObject({ ...effect, before: anchor, offsetS: z.number().negative().optional() }),
  z.strictObject({ ...effect, during: z.string().regex(/^\S+$/), everyS: seconds.optional() }),
]);
type Cue = z.infer<typeof sfxSchema>;

/** Mix one voice. Phase, envelopes and noise are local to the hit, never the timeline position. */
function synthesize(
  output: Float32Array, start: number, length: number, sampleRate: number, cue: Cue, seed: number,
) {
  const radians = 2 * Math.PI / sampleRate;
  const gain = cue.gain ?? 1;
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
    output[start + i] = output[start + i]! + gain * edge * value;
  }
}

/** Mono stem. Absolute frame boundaries and each repeat are rounded only once. */
export function renderSfx(cues: Cue[], timeline: AudioTimeline, sampleRate: number): Float32Array {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new BayaanError('Invalid SFX sample rate');
  const samples = (frame: number) => frame / timeline.fps * sampleRate;
  const size = Math.round(samples(timeline.durationInFrames));
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 ** 28) {
    throw new BayaanError('Invalid or oversized SFX stem');
  }
  const output = new Float32Array(size);
  let work = 0;
  for (const input of cues) {
    const cue = sfxSchema.parse(input);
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
      synthesize(output, start, length, sampleRate, cue, 0x5eed + hit);
      if (period === undefined) break;
    }
  }
  return output;
}

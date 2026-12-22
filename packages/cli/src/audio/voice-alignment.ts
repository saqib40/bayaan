import { z } from 'zod';
import { BayaanError } from '../errors.js';
import type { AudioTimeline } from './timeline.js';

// Only scenes whose duration differs from the original voice recording need an entry.
export const sourceDurationsSchema = z.array(z.strictObject({
  scene: z.string().min(1),
  frames: z.int().positive(),
}));
type Durations = z.infer<typeof sourceDurationsSchema>;

export function updateSourceDurations(entries: Durations = [], scene: string, before: number, after: number) {
  const original = entries.find(e => e.scene === scene);
  if (after === (original?.frames ?? before)) return entries.filter(e => e.scene !== scene);
  return original ? entries : [...entries, { scene, frames: before }];
}

/** Map time-zero recordings into a ripple edit without stretching dialogue or rewriting the originals.
 * Round absolute sample boundaries on both clocks, not a running sum of rounded frame deltas. */
export function voiceAlignment(timeline: AudioTimeline, entries: Durations = [], rate: number) {
  const edits = entries.map(({ scene, frames }) => {
    const range = timeline.ranges.get(scene);
    if (!range) throw new BayaanError(`Unknown voice source scene "${scene}".`);
    return { ...range, frames };
  }).sort((a, b) => a.from - b.from);
  const sample = (frame: number) => Math.round(frame / timeline.fps * rate);
  let source = 0, target = 0;
  const spans: { read: number; write: number; count: number }[] = [];
  function copyUntil(sourceEnd: number, targetEnd: number) {
    const read = sample(source);
    const write = sample(target);
    const count = Math.min(sample(sourceEnd) - read, sample(targetEnd) - write);
    spans.push({ read, write, count });
    source = sourceEnd;
    target = targetEnd;
  }
  for (const edit of edits) {
    if (edit.from < target) throw new BayaanError('Overlapping or duplicate voice source durations.');
    copyUntil(source + edit.from - target + edit.frames, edit.from + edit.durationInFrames);
  }
  copyUntil(source + timeline.durationInFrames - target, timeline.durationInFrames);
  const samples = sample(source);
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 600 * rate) {
    throw new BayaanError('Voice source timeline must fit within 10 minutes.');
  }
  return {
    samples,
    add(mix: Float32Array, clip: Float32Array) {
      for (const { read, write, count } of spans) {
        const length = Math.min(count * 2, clip.length - read * 2);
        for (let i = 0; i < length; i++) mix[write * 2 + i] = mix[write * 2 + i]! + clip[read * 2 + i]!;
      }
    },
  };
}

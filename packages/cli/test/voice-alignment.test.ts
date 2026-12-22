import { describe, expect, it } from 'vitest';
import { updateSourceDurations, voiceAlignment } from '../src/audio/voice-alignment.js';

const timeline = {
  fps: 30, durationInFrames: 10,
  ranges: new Map([
    ['a', { from: 0, durationInFrames: 4 }],
    ['b', { from: 5, durationInFrames: 2 }],
    ['c', { from: 7, durationInFrames: 3 }],
  ]),
};

describe('ripple voice alignment', () => {
  it('preserves the original duration across multiple edits and forgets restored durations', () => {
    const first = updateSourceDurations(undefined, 'a', 2, 3);
    const second = updateSourceDurations(first, 'a', 3, 4);
    expect(second).toEqual([{ scene: 'a', frames: 2 }]);
    expect(updateSourceDurations(second, 'a', 4, 2)).toEqual([]);
  });

  it('pads, trims and shifts the original stereo samples, retaining gaps and mixing multiple sources', () => {
    const mapping = voiceAlignment(timeline, [{ scene: 'b', frames: 5 }, { scene: 'a', frames: 2 }], 30);
    expect(mapping.samples).toBe(11);
    const mix = new Float32Array(20);
    const clip = Float32Array.from({ length: 22 }, (_, i) => i + 1);
    mapping.add(mix, clip);
    mapping.add(mix, clip.subarray(0, 2));
    expect([...mix]).toEqual([2, 4, 3, 4, 0, 0, 0, 0, 5, 6, 7, 8, 9, 10, 17, 18, 19, 20, 21, 22]);
  });

  it('moves onsets to absolute rounded sample indices at fractional FPS', () => {
    const mapping = voiceAlignment({ ...timeline, fps: 29.97 }, [{ scene: 'a', frames: 3 }], 48000);
    const mix = new Float32Array(40000), clip = new Float32Array(40000);
    clip[2 * Math.round(3 / 29.97 * 48000)] = 1;
    mapping.add(mix, clip);
    expect(mix.indexOf(1)).toBe(2 * Math.round(4 / 29.97 * 48000));
  });

  it('refuses ambiguous source maps and unbounded decodes', () => {
    const entry = { scene: 'b', frames: 1 };
    expect(() => voiceAlignment(timeline, [entry, entry], 30)).toThrow(/duplicate/);
    expect(() => voiceAlignment(timeline, [{ ...entry, scene: 'gone' }], 30)).toThrow(/Unknown/);
    expect(() => voiceAlignment(timeline, [{ ...entry, frames: 19000 }], 30)).toThrow(/10 minutes/);
  });
});

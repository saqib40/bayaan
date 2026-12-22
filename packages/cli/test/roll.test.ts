import { describe, expect, it } from 'vitest';
import { planRoll } from '../src/timeline/ripple.js';

const source = `export const FPS = 29.97;
export const DURATION_IN_FRAMES = 300;
export const scenes = [
  {id:'a', from:0, durationInFrames:102, refRange:[0,3]},
  {id:'b', from:/* cut */102, durationInFrames:78, marks:{from:102}},
  {id:'c', from:180, durationInFrames:120}
] as const;
export const acts = [
  {id:'intro', from:0, durationInFrames:102},
  {id:'body', from:102, durationInFrames:198},
  {id:'both', from:0, durationInFrames:180}
];
export const beats = [1, 90, 102, 179, 180];`.replaceAll('\n', '\r\n');

describe('timeline roll', () => {
  it('repairs one late cut and its act anchors without changing other timing or trivia', () => {
    const plan = planRoll(source, 102, 90);
    expect(plan).toMatchObject({
      scene: 'a', nextScene: 'b', fromFrame: 102, toFrame: 90, delta: -12,
      fps: 29.97, oldDuration: 300, newDuration: 300, movedBeats: 0, removedBeats: 0,
    });
    expect(plan.changes.map(c => [c.id, c.newFrom, c.newDurationInFrames])).toEqual([
      ['a', 0, 90], ['b', 90, 90], ['intro', 0, 90], ['body', 90, 210],
    ]);
    expect(plan.source).toBe(source.replaceAll('durationInFrames:102', 'durationInFrames:90')
      .replace('/* cut */102, durationInFrames:78', '/* cut */90, durationInFrames:90')
      .replace('from:102, durationInFrames:198', 'from:90, durationInFrames:210'));
    expect(planRoll(plan.source, 90, 102).source).toBe(source);
    expect(() => planRoll(plan.source, 102, 90)).toThrow(/No shared/);
  });

  it('accepts a one-frame scene, and a no-op is byte-identical', () => {
    expect(planRoll(source, 102, 179).changes[1]?.newDurationInFrames).toBe(1);
    expect(planRoll(source, 180, 103).changes[0]?.newDurationInFrames).toBe(1);
    expect(planRoll(source, 102, 102)).toMatchObject({ source, delta: 0, changes: [] });
  });

  it.each([[0, 10], [1, 90], [102, 180], [180, 102], [300, 299], [102.5, 90], [102, NaN], [102, -1]])(
    'rejects invalid or stale frame targets: %s → %s', (from, to) => {
      expect(() => planRoll(source, from, to)).toThrow();
    });

  it('rejects gaps, overlaps, collapsed acts and nonliteral timing', () => {
    expect(() => planRoll(source.replace('Frames:102', 'Frames:101'), 102, 90)).toThrow(/shared/);
    expect(() => planRoll(source.replace('from:180', 'from:179'), 102, 90)).toThrow(/Overlapping/);
    expect(() => planRoll(source.replace('from:0, durationInFrames:102}', 'from:94, durationInFrames:8}'), 102, 90))
      .toThrow(/collapse act/);
    expect(() => planRoll(source.replace('/* cut */102', 'calculate()'), 102, 90)).toThrow(/literal/);
  });
});

import { describe, expect, it } from 'vitest';
import { parseAudioTimeline } from '../src/audio/timeline.js';
import { BayaanError } from '../src/errors.js';
import { renderProject } from '../src/scaffold/templates.js';
import { buildTimeline } from '../src/scaffold/timeline.js';
import { planRipple } from '../src/timeline/ripple.js';

const source = `
export const FPS = 29.97;
export const DURATION_IN_FRAMES: number = 100;
export const scenes = [
  {id: 'open', from: 3, durationInFrames: 10},
  {id: 'pick', from: 20, "durationInFrames": /* tail */ 20, refRange: [20, 40], marks: {from: 50}},
  {"from": 50, durationInFrames: 40, id: "last"},
] as const satisfies readonly SceneTiming[];
`;

const acts = `
export const acts: readonly Act[] = [
  {id: 'before', from: 3, durationInFrames: 27},
  {id: 'around', from: 18, durationInFrames: 32},
  {id: 'to-cut', from: 22, durationInFrames: 18},
  {id: 'after', from: 40, durationInFrames: 5},
  {id: 'ends-in-tail', from: 25, durationInFrames: 12},
  {id: 'starts-in-tail', from: 35, durationInFrames: 10},
];
`;

describe('planRipple', () => {
  it('extends a generated scene to an absolute duration and round-trips the scaffold byte for byte', async () => {
    const timeline = buildTimeline({
      scenes: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }],
      beats: [0, 1.5, 2, 2.9].map(time => ({ time })), duration: 3, fps: 29.97,
    });
    const files = await renderProject({
      timeline, packageName: 'demo', compositionId: 'Demo', referenceName: 'demo',
      referenceDuration: 3, width: 640, height: 360, palette: null, framesDir: null, frames: [], audio: null,
    });
    const original = files.get('src/timeline.ts')!;
    const plan = planRipple(original, 'scene02', 45);
    expect(plan).toEqual({
      source: original.replace('DURATION_IN_FRAMES = 90', 'DURATION_IN_FRAMES = 105')
        .replace('from: 30, durationInFrames: 30', 'from: 30, durationInFrames: 45')
        .replace('from: 60', 'from: 75')
        .replace('[0, 45, 60, 87]', '[0, 45, 75, 102]'),
      fps: 29.97, oldDuration: 90, newDuration: 105, delta: 15, movedBeats: 2, removedBeats: 0,
      changes: [
        { id: 'scene02', kind: 'scene', from: 30, durationInFrames: 30, newFrom: 30, newDurationInFrames: 45 },
        { id: 'scene03', kind: 'scene', from: 60, durationInFrames: 30, newFrom: 75, newDurationInFrames: 30 },
      ],
    });
    expect(planRipple(plan.source, 'scene02', 30).source).toBe(original);
  });

  it('trims [newEnd, oldEnd), keeps gaps and trailing padding, and clamps either edge of an act', () => {
    const plan = planRipple(source + acts + 'export const beats = [0, 29, 30, 39, 40, 49, 99];', 'pick', 10);
    expect(plan).toMatchObject({ oldDuration: 100, newDuration: 90, delta: -10, removedBeats: 2, movedBeats: 3 });
    expect(plan.source).toContain('export const beats = [0, 29, 30, 39, 89];');
    expect(plan.changes.map(change => change.id)).toEqual([
      'pick', 'last', 'around', 'to-cut', 'after', 'ends-in-tail', 'starts-in-tail',
    ]);
    expect(plan.changes.at(-1)).toEqual({
      id: 'starts-in-tail', kind: 'act', from: 35, durationInFrames: 10, newFrom: 30, newDurationInFrames: 5,
    });
    expect(Object.fromEntries(parseAudioTimeline(plan.source).ranges)).toEqual({
      open: { from: 3, durationInFrames: 10 },
      pick: { from: 20, durationInFrames: 10 },
      last: { from: 40, durationInFrames: 40 },
      before: { from: 3, durationInFrames: 27 },
      around: { from: 18, durationInFrames: 22 },
      'to-cut': { from: 22, durationInFrames: 8 },
      after: { from: 30, durationInFrames: 5 },
      'ends-in-tail': { from: 25, durationInFrames: 5 },
      'starts-in-tail': { from: 30, durationInFrames: 5 },
    });
  });

  it('moves both act boundaries at the cut on extension, leaving earlier edges alone', () => {
    const plan = planRipple(source + acts, 'pick', 25);
    const { ranges } = parseAudioTimeline(plan.source);
    expect(ranges.get('to-cut')).toEqual({ from: 22, durationInFrames: 23 });
    expect(ranges.get('after')).toEqual({ from: 45, durationInFrames: 5 });
    expect(ranges.get('ends-in-tail')).toEqual({ from: 25, durationInFrames: 12 });
    expect(ranges.get('starts-in-tail')).toEqual({ from: 35, durationInFrames: 15 });
  });

  it('edits only timing tokens, preserving CRLF, misleading text, comments and metadata without execution', () => {
    const input = `
// export const DURATION_IN_FRAMES = 100;
const fake = "export const beats = [30, 40];";
throw new Error('do not run');
${source}
export const beats = [29, 30 /* keep */, 39, // old cut
  40, 80,] as const;
`.replaceAll('\n', '\r\n');
    expect(planRipple(input, 'pick', 10).source).toBe(input
      .replace('number = 100', 'number = 90')
      .replace('/* tail */ 20', '/* tail */ 10')
      .replace('"from": 50', '"from": 40')
      .replace('29, 30 /* keep */, 39,', '29 /* keep */,')
      .replace('40, 80,', '30, 70,'));
  });

  it.each([
    ['[30, 39, 40]', '[30]'], ['[30, 39,]', '[]'], ['[30]', '[]'],
    ['[29, 30, 39]', '[29]'], ['[29, 39,]', '[29,]'], ['[]', '[]'],
  ])('removes beat separators without leaving holes: %s → %s', (before, after) => {
    const plan = planRipple(source + `export const beats = ${before};`, 'pick', 10);
    expect(plan.source).toContain(`export const beats = ${after};`);
    expect(planRipple(plan.source, 'pick', 10).source).toBe(plan.source);
  });

  it('returns an identical no-op, including semicolon-free declarations and numeric spelling', () => {
    const input = (source + acts + 'export const beats = [30, 40.0];').replaceAll(';', '');
    expect(planRipple(input, 'pick', 20)).toEqual({
      source: input, fps: 29.97, oldDuration: 100, newDuration: 100, delta: 0,
      changes: [], movedBeats: 0, removedBeats: 0,
    });
  });

  it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER])(
    'rejects invalid or overflowing durations: %s', frames => {
      expect(() => planRipple(source, 'pick', frames)).toThrow(BayaanError);
    },
  );

  it('rejects unknown scenes, act IDs, and cuts that would collapse an act', () => {
    expect(() => planRipple(source, 'missing', 12)).toThrow(/missing/);
    expect(() => planRipple(source + acts, 'before', 12)).toThrow(/before/);
    expect(() => planRipple(source + acts, 'pick', 5)).toThrow(/collapse.*ends-in-tail/);
  });

  it.each([
    ['from: 20', 'from: 12'], ['from: 3,', 'from: 40,'], ['"last"', '"pick"'],
    ['from: 20', 'from: 20, from: 21'], ['from: 20', 'from: getStart()'],
    ['number = 100', 'number = 9007199254740992'], ['number = 100', 'number = 80'],
    ['number = 100', 'number = 9007199254740990.5'], ['29.97', '9007199254740992'],
    ['29.97', '30000 / 1001'], ['29.97', '0'], ['refRange: [20, 40]', '...extra'],
    ['] as const', '].map(edit) as const'],
  ])('rejects invalid timelines even for a no-op: %s → %s', (before, after) => {
    expect(() => planRipple(source.replace(before, after), 'pick', 20)).toThrow(BayaanError);
  });

  it.each([
    'export const acts = makeActs();', 'export const acts = [{id:"pick", from:0, durationInFrames:1}];',
    'export const beats = [1 + 2];', 'export const beats = [10, 10];', 'export const beats = [10, 9];',
    'export const beats = [100];', 'export const beats = [-1];', 'export const beats = [2.5];',
    'export const beats = []; export const beats = [];', 'export let beats = [40];',
    'export {events as beats};', 'export const beats = frames;', 'export const {beats} = makeTimeline();',
    'export const other = 1, beats = getBeats();', 'export function acts() { return []; }',
  ])('rejects unsupported or invalid optional timing data: %s', extra => {
    expect(() => planRipple(source + extra, 'pick', 10)).toThrow(BayaanError);
  });

  it('keeps the audio API independent of nonliteral beat declarations', () => {
    expect(parseAudioTimeline(source + 'export const beats = makeBeats();')).toEqual(parseAudioTimeline(source));
  });
});

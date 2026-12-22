import { describe, expect, it } from 'vitest';
import { renderSfx, sfxSchema } from '../src/audio/sfx.js';
import { parseAudioTimeline } from '../src/audio/timeline.js';
import { renderProject } from '../src/scaffold/templates.js';
import { buildTimeline } from '../src/scaffold/timeline.js';

const source = `
  export const FPS = 29.97;
  export const DURATION_IN_FRAMES = 120;
  export const scenes = [
    {id: 'open', from: 0, durationInFrames: 15, refRange: [0, 0.5]},
    {id: "scene02", from: 15, durationInFrames: 30, marks: {flash: 0.85}},
  ] as const satisfies readonly SceneTiming[];
  export const acts: readonly Act[] = [
    {"id": "act-1", from: 15, durationInFrames: 60, },
  ];
`;

describe('static audio timeline', () => {
  it('reads the generated scaffold, including TS declarations and helpers, without requiring acts', async () => {
    const timeline = buildTimeline({ scenes: [], beats: [], duration: 2, fps: 30 });
    const files = await renderProject({
      timeline, packageName: 'demo', compositionId: 'Demo', referenceName: 'demo',
      referenceDuration: 2, width: 640, height: 360, palette: null, framesDir: null, frames: [], audio: null,
    });
    expect(parseAudioTimeline(files.get('src/timeline.ts')!)).toEqual({
      fps: 30, durationInFrames: 60, ranges: new Map([['scene01', { from: 0, durationInFrames: 60 }]]),
    });
  });

  it('ignores misleading comments, strings and unrelated code without executing it', () => {
    const parsed = parseAudioTimeline(`
      // export const FPS = 1;
      /* export const acts = []; */
      const fake = "export const scenes = [];";
      throw new Error('must not run');
      ${source}
    `);
    expect(parsed.fps).toBe(29.97);
    expect(parsed.ranges.size).toBe(3);
    expect(parsed.ranges.get('act-1')).toEqual({ from: 15, durationInFrames: 60 });
  });

  it('requires a declaration boundary between literals', () => {
    expect(parseAudioTimeline(source.replaceAll(';', ''))).toEqual(parseAudioTimeline(source));
    expect(() => parseAudioTimeline(source.replace(';\n  export', ' export'))).toThrow();
  });

  it.each([
    ['29.97', '0'], ['29.97', '30 / 2'], ['120;', '1.5;'], ['120;', 'getLength();'],
    ['export const scenes', 'const scenes'], ['"scene02"', "'open'"], ['"act-1"', "'open'"],
    ['id: "scene02"', 'id: "x", id: "y"'], ['from: 0', 'from: -1'], ['from: 0', 'from: 0.5'],
    ['from: 0', 'from: 0 + 1'], ['from: 0', 'from: 0, ...overrides'], ['from: 0,', 'from: 0'],
    ['durationInFrames: 60', 'durationInFrames: 106'], ['durationInFrames: 60', 'durationInFrames: 0'],
    ['] as const', '].map(change) as const'], ['act-1', ''], ['0.85', '['.repeat(32) + '0' + ']'.repeat(32)],
  ])('rejects invalid or nonliteral data: %s → %s', (part, replacement) => {
    expect(() => parseAudioTimeline(source.replace(part, replacement))).toThrow();
  });

  it('rejects duplicate exports and unterminated syntax', () => {
    expect(() => parseAudioTimeline(`${source} export const FPS = 30;`)).toThrow(/duplicate/i);
    expect(() => parseAudioTimeline(`${source} /*`)).toThrow(/comment/i);
    expect(() => parseAudioTimeline(source.replace('];', ';'))).toThrow();
  });
});

describe('procedural timeline SFX', () => {
  const timeline = parseAudioTimeline(source);
  const rate = 8000;
  const sample = (frame: number) => Math.round(frame * rate / timeline.fps);
  const first = (audio: Float32Array) => audio.findIndex(value => value !== 0);

  it.each(['sub_hit', 'riser', 'whoosh', 'ui_pop', 'tick'] as const)('renders deterministic %s at the exact edited frame', type => {
    const cue = { type, at: 'scene02.start', durationS: 0.1 };
    const audio = renderSfx([cue], timeline, rate);
    expect(audio.length).toBe(sample(120));
    expect(audio.every(Number.isFinite)).toBe(true);
    expect(first(audio)).toBe(sample(15));
    expect(audio.slice(sample(15) + 800).every(value => value === 0)).toBe(true);
    const edited = parseAudioTimeline(source.replace('from: 15', 'from: 23'));
    const shifted = renderSfx([cue], edited, rate);
    expect(first(shifted)).toBe(sample(23));
    expect(shifted.slice(sample(23), sample(23) + 800)).toEqual(audio.slice(sample(15), sample(15) + 800));
  });

  it('places an offset whoosh before an act and sums gains at a scene end', () => {
    const before = renderSfx([{ type: 'whoosh', before: 'act-1.start', offsetS: -0.1 }], timeline, rate);
    expect(first(before)).toBe(sample(15) - 800);
    const cue = { type: 'ui_pop' as const, at: 'scene02.end' };
    const pop = renderSfx([cue], timeline, rate);
    expect(first(pop)).toBe(sample(45));
    const half = { ...cue, gain: 0.5 };
    expect(renderSfx([half, half], timeline, rate)).toEqual(pop);
  });

  it('fills the half-open act for a riser and repeats ticks without accumulating rounding error', () => {
    const riser = renderSfx([{ type: 'riser', during: 'act-1' }], timeline, rate);
    expect(first(riser)).toBe(sample(15));
    expect(riser.findLastIndex(value => value !== 0)).toBe(sample(75) - 1);
    const everyS = 0.10005;
    const ticks = renderSfx([{ type: 'tick', during: 'act-1', everyS, durationS: 0.01 }], timeline, rate);
    const starts: number[] = [];
    ticks.forEach((value, i) => { if (value && !ticks[i - 1]) starts.push(i); });
    const expected = Array.from({ length: 21 }, (_, i) => Math.round((15 / timeline.fps + i * everyS) * rate));
    expect(starts).toEqual(expected);
    expect(ticks.slice(sample(75)).every(value => value === 0)).toBe(true);
  });

  it.each([
    { type: 'tick' }, { type: 'unknown', at: 'open.start' }, { type: 'tick', at: 'open' },
    { type: 'tick', at: 'open.start', during: 'open' }, { type: 'tick', at: 'open.end', everyS: 1 },
    { type: 'tick', during: 'open', everyS: 0 }, { type: 'tick', before: 'open.end', offsetS: 1 },
    { type: 'tick', during: 'open', durationS: -1 }, { type: 'tick', during: 'open', gain: -1 },
  ])('rejects ambiguous or invalid cue %j', cue => {
    expect(sfxSchema.safeParse(cue).success).toBe(false);
  });

  it('reports unknown IDs, out-of-bounds starts and impossible sample intervals', () => {
    expect(() => renderSfx([{ type: 'tick', at: 'lost.start' }], timeline, rate)).toThrow(/lost/);
    expect(() => renderSfx([{ type: 'tick', before: 'open.start' }], timeline, rate)).toThrow(/outside/);
    expect(() => renderSfx([{ type: 'tick', during: 'open', everyS: 1e-9 }], timeline, rate)).toThrow(/everyS/);
    expect(() => renderSfx([{ type: 'tick', during: 'open', everyS: Number.MAX_VALUE }], timeline, rate)).toThrow();
    expect(() => renderSfx([], timeline, 0)).toThrow(/sample rate/);
  });
});

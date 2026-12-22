import { describe, expect, it } from 'vitest';
import { focusRange, nextCommands } from '../src/diff/compare.js';
import { detectCuts, mergeCuts, type DetectedCut } from '../src/diff/cuts.js';
import { findHints } from '../src/diff/hints.js';
import { rhythmPenalty } from '../src/diff/metrics.js';
import { SIGNAL_FRAME_BYTES } from '../src/diff/signals.js';
import {
  DEFAULT_WEIGHTS,
  buildSeries,
  cutPenalty,
  distinctWindows,
  matchCuts,
  parseSsimStats,
  pearson,
  rankWindows,
  renderCheckReport,
  renderDiffReport,
  scoreWindow,
  slidingWindows,
  type CutEvent,
  type Signals,
} from '../src/index.js';

const cut = (time: number, prominence = 0.8, score = prominence): DetectedCut => ({ time, score, prominence });

/** Signals sampled at 10 fps from 0s; series default to identical moving, flat-colour content. */
function signals(options: {
  count?: number;
  refEnergy?: (k: number) => number;
  renderEnergy?: (k: number) => number;
  refLuma?: (k: number) => number;
  renderLuma?: (k: number) => number;
  cuts?: CutEvent[];
  ssim?: number;
}): Signals {
  const count = options.count ?? 40;
  const ks = Array.from({ length: count }, (_, k) => k);
  const refEnergy = options.refEnergy ?? ((k: number) => 8 + 6 * Math.sin(k / 2));
  const refLuma = options.refLuma ?? ((k: number) => 100 + 40 * Math.sin(k / 5));
  const series = (energy: (k: number) => number, luma: (k: number) => number) => ({
    energy: ks.map((k) => (k === 0 ? null : energy(k))),
    luma: ks.map(luma),
    colour: ks.map((k) => (k < count / 2 ? '#ff0000' : '#0000ff')),
    frames: count * 3,
  });
  return {
    from: 0,
    to: count / 10,
    fps: 10,
    times: ks.map((k) => k / 10),
    ref: series(refEnergy, refLuma),
    render: series(options.renderEnergy ?? refEnergy, options.renderLuma ?? refLuma),
    ssim: ks.map(() => options.ssim ?? 1),
    cuts: options.cuts ?? [],
  };
}

describe('detectCuts', () => {
  it('scores a frame by how far it stands out from its neighbours, ignoring repeated frames', () => {
    const frames = [0.02, 0, 0.03, 0, 0.9, 0, 0.02, 0.03, 0].map((score, i) => ({ time: i / 30, score }));

    expect(detectCuts(frames)).toEqual([{ time: 4 / 30, score: 0.9, prominence: 0.88 }]);
  });

  it('keeps fast continuous motion (high score on every frame) as weak candidates only', () => {
    const frames = [0.4, 0.42, 0.45, 0.41, 0.47, 0.44, 0.4, 0.43].map((score, i) => ({ time: i / 30, score }));

    const cuts = detectCuts(frames);

    expect(cuts).toHaveLength(8);
    expect(Math.max(...cuts.map((c) => c.prominence))).toBeLessThan(0.1);
  });

  it.each([24, 30, 60])('does not use a distant cut across a still as the baseline at %i fps', fps => {
    const montage = (first: number) => detectCuts(Array.from({ length: fps * 4 }, (_, i) => ({
      time: i / fps, score: i === first || i === 3 * fps ? 0.8 : 0.005,
    })));
    const ref = montage(fps);
    expect(ref.map(c => c.prominence)).toEqual([0.8, 0.8]);
    for (const frames of [-12, 0, 12]) {
      const events = matchCuts(ref, montage(fps + frames));
      expect(events.map(e => e.status)).toEqual(['matched', 'matched']);
      expect(events[0]?.offset).toBeCloseTo(frames / fps, 3);
      expect(events[1]?.offset).toBe(0);
    }
  });

  it('keeps rapid motion with duplicated frames weak even between static holds', () => {
    const frames = Array.from({ length: 180 }, (_, i) => ({
      time: i / 60, score: i >= 60 && i < 120 && i % 3 === 0 ? 0.6 : 0,
    }));
    const candidates = detectCuts(frames);
    expect(candidates).toHaveLength(20);
    expect(matchCuts(candidates, [])).toEqual([]);
  });

  it('does not turn a small isolated change on a static background into a cut', () => {
    const frames = Array.from({ length: 90 }, (_, i) => ({ time: i / 30, score: i === 45 ? 0.2 : 0 }));
    expect(matchCuts(detectCuts(frames), [])).toEqual([]);
  });
});

describe('mergeCuts', () => {
  it('merges detections within 0.1s into the most prominent one', () => {
    expect(mergeCuts([cut(2.033, 0.2), cut(2, 0.9), cut(2.5, 0.6)])).toEqual([cut(2, 0.9), cut(2.5, 0.6)]);
  });
});

describe('cutPenalty', () => {
  it('ignores frame-rounding offsets, grows linearly and saturates at 0.5s', () => {
    expect(cutPenalty(0.033)).toBe(0);
    expect(cutPenalty(-0.27)).toBe(0.5);
    expect(cutPenalty(0.5)).toBe(1);
    expect(cutPenalty(1.2)).toBe(1);
    expect(cutPenalty(null)).toBe(1);
  });
});

describe('matchCuts', () => {
  it('pairs cuts in order and reports offsets, missing and extra cuts', () => {
    const events = matchCuts([cut(2), cut(4), cut(6)], [cut(2.033), cut(4.5), cut(7.2)]);

    expect(events).toEqual([
      { status: 'matched', ref: 2, render: 2.033, offset: 0.033, penalty: 0 },
      { status: 'matched', ref: 4, render: 4.5, offset: 0.5, penalty: 1 },
      { status: 'missing', ref: 6, render: null, offset: null, penalty: 1 },
      { status: 'extra', ref: null, render: 7.2, offset: null, penalty: 1 },
    ]);
  });

  it('keeps a run of uniformly late cuts paired rather than re-pairing with a coincidental weak detection', () => {
    const events = matchCuts([cut(6.867), cut(7.367)], [cut(6.867, 0.1, 0.16), cut(7.267), cut(7.767)]);

    expect(events.map((e) => [e.ref, e.render])).toEqual([
      [6.867, 7.267],
      [7.367, 7.767],
    ]);
  });

  it('lets a weak detection confirm a strong cut, and ignores unpaired weak detections', () => {
    const events = matchCuts([cut(3, 0.4), cut(5, 0.2)], [cut(3.033, 0.1, 0.22), cut(8, 0.2)]);

    expect(events).toEqual([{ status: 'matched', ref: 3, render: 3.033, offset: 0.033, penalty: 0 }]);
  });
});

describe('pearson and rhythmPenalty', () => {
  it('correlates curves and treats one flat curve as uncorrelated', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1);
    expect(rhythmPenalty([1, 2, 3, 4], [5, 5, 5, 5], 0.1)).toEqual({ penalty: 0.5, correlation: null });
    expect(rhythmPenalty([5, 5, 5], [5, 5, 5], 0.1)).toEqual({ penalty: 0, correlation: null });
  });
});

describe('buildSeries', () => {
  function frame(gray: number): Uint8Array {
    return new Uint8Array(SIGNAL_FRAME_BYTES).fill(gray);
  }
  function raw(frames: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(frames.length * SIGNAL_FRAME_BYTES);
    frames.forEach((f, i) => out.set(f, i * SIGNAL_FRAME_BYTES));
    return out;
  }

  it('averages luma and frame-difference energy per sample bucket and finds the dominant colour', () => {
    // 4 signal frames per sample: 10, 20, 30, 40 | 40, 40, 40, 40
    const series = buildSeries(raw([10, 20, 30, 40, 40, 40, 40, 40].map(frame)), { signalRate: 8, sampleRate: 2, count: 2 });

    expect(series.luma).toEqual([25, 40]);
    expect(series.energy).toEqual([10, 0]);
    expect(series.colour[1]).toBe('#282828');
    expect(series.frames).toBe(8);
  });

  it('holds the last bucket with no motion when the video ends early', () => {
    const series = buildSeries(raw([frame(50), frame(60)]), { signalRate: 2, sampleRate: 2, count: 4 });

    expect(series.luma).toEqual([50, 60, 60, 60]);
    expect(series.energy).toEqual([null, 10, 0, 0]);
  });
});

describe('parseSsimStats', () => {
  it('reads All (or Y) per frame and leaves unparsable frames null', () => {
    const stats = [
      'n:1 Y:0.912345 U:0.95 V:0.96 All:0.930000 (11.549020)',
      'n:2 Y:1.000000 All:1.000000 (inf)',
      'n:4 Y:0.5 (3.0)',
    ].join('\n');

    expect(parseSsimStats(stats)).toEqual([0.93, 1, null, 0.5]);
  });
});

describe('scoreWindow', () => {
  it('scores identical signals 0', () => {
    expect(scoreWindow(signals({}), 0, 40).score).toBe(0);
  });

  it('combines component scores with the documented weights', () => {
    const window = scoreWindow(
      signals({ renderEnergy: () => 0, ssim: 0.6, cuts: [{ status: 'missing', ref: 1, render: null, offset: null, penalty: 1 }] }),
      0,
      40,
    );
    const weighted = (Object.keys(DEFAULT_WEIGHTS) as (keyof typeof DEFAULT_WEIGHTS)[]).reduce(
      (sum, name) => sum + DEFAULT_WEIGHTS[name] * window.components[name].score,
      0,
    );

    expect(window.components.cuts).toMatchObject({ score: 1, missing: 1 });
    expect(window.components.motion.score).toBeGreaterThanOrEqual(0.8);
    expect(window.components.ssim.score).toBeCloseTo(0.4);
    expect(window.score).toBeCloseTo(weighted, 3);
    expect(window.main).toBe('cuts');
  });

  it('scores luma rhythm, not absolute brightness (a brand recreation may be brighter throughout)', () => {
    const brighter = scoreWindow(signals({ renderLuma: (k) => 160 + 40 * Math.sin(k / 5) }), 0, 40);
    const inverted = scoreWindow(signals({ renderLuma: (k) => 100 - 40 * Math.sin(k / 5) }), 0, 40);

    expect(brighter.components.luma.score).toBe(0);
    expect(brighter.components.luma.meanAbsDelta).toBe(60);
    expect(inverted.components.luma).toMatchObject({ score: 0.5, correlation: -1 });
  });
});

describe('window ranking', () => {
  it('slides windows by step and aligns the last one to the end', () => {
    expect(slidingWindows(10, 4, 2)).toEqual([[0, 4], [2, 6], [4, 8], [6, 10]]);
    expect(slidingWindows(9, 4, 2)).toEqual([[0, 4], [2, 6], [4, 8], [5, 9]]);
    expect(slidingWindows(3, 4, 2)).toEqual([[0, 3]]);
  });

  it('ranks the frozen range first and keeps only non-overlapping windows in the distinct list', () => {
    const frozen = signals({ renderEnergy: (k) => (k >= 20 && k < 28 ? 0 : 8 + 6 * Math.sin(k / 2)) });

    const ranked = rankWindows(frozen, slidingWindows(40, 8, 4));
    const distinct = distinctWindows(ranked);

    expect(ranked[0]).toMatchObject({ from: 2, to: 2.8, start: 20, end: 28 });
    expect(ranked[0]!.score).toBeGreaterThan(ranked.at(-1)!.score);
    expect(distinct.every((w, i) => distinct.slice(i + 1).every((o) => o.to <= w.from || o.from >= w.to))).toBe(true);
  });
});

describe('findHints', () => {
  it('turns a late cut and a frozen range into concrete, ranked hints', () => {
    const late: CutEvent = { status: 'matched', ref: 1.2, render: 1.5, offset: 0.3, penalty: 0.565 };
    const s = signals({ renderEnergy: (k) => (k >= 20 && k < 28 ? 0 : 8 + 6 * Math.sin(k / 2)), cuts: [late] });

    const hints = findHints(s, 0, 40);

    expect(hints.map((h) => h.kind)).toEqual(['motion', 'cut']);
    expect(hints[0]!.message).toMatch(/^Render has much less motion 2\.00s–2\.80s \(reference energy [\d.]+ vs render 0\) — check easing\/duration/);
    expect(hints[1]!.message).toBe(
      'Cut at 1.20s in reference is 0.30s late in render (render cut at 1.50s) — shorten the scene before it by 0.30s.',
    );
  });
});

describe('focusRange and nextCommands', () => {
  it('widens the worst window to its cut events with padding and suggests zoom then diff', () => {
    const cuts: CutEvent[] = [{ status: 'matched', ref: 4, render: 4.5, offset: 0.5, penalty: 1 }];
    const range = focusRange({ from: 4.25, to: 4.75 }, cuts, { from: 3, to: 5 });

    expect(range).toEqual({ from: 3.8, to: 4.95 });
    expect(nextCommands(range, 'ref clips/spot.mp4', { render: 'out/v.mp4' }, 10)).toEqual([
      "bayaan zoom 'ref clips/spot.mp4' --from 3.80 --to 4.95 --fps 30",
      'bayaan diff --from 3.80 --to 4.95 --fps 10 --render out/v.mp4',
    ]);
  });

  it('flattens newlines and control characters in suggested commands', () => {
    const [zoom] = nextCommands({ from: 1, to: 2 }, 'ref\n--injected.mp4', {}, 10);

    expect(zoom).not.toContain('\n');
    expect(zoom).toContain("'ref --injected.mp4'");
  });
});

describe('reports', () => {
  const late: CutEvent = { status: 'matched', ref: 1.2, render: 1.7, offset: 0.5, penalty: 1 };
  const s = signals({ renderEnergy: (k) => (k >= 20 && k < 28 ? 0 : 8 + 6 * Math.sin(k / 2)), cuts: [late] });
  const window = scoreWindow(s, 0, 40);
  const subWindows = distinctWindows(rankWindows(s, slidingWindows(40, 5, 2)));

  it('writes an agent-facing diff report: verdict, ranked sub-windows, hints, cuts, images and next commands', () => {
    const report = renderDiffReport({
      from: 0,
      to: 4,
      fps: 10,
      threshold: 0.3,
      weights: DEFAULT_WEIGHTS,
      window,
      subWindows,
      hints: findHints(s, 0, 40),
      cuts: [late],
      reference: 'ref.mp4',
      render: 'render.mp4',
      images: [{ file: '.bayaan/diffs/0.000-4.000@10/grid-01.jpg', from: 0, to: 0.8 }],
      labels: true,
      metrics: '.bayaan/diffs/0.000-4.000@10/metrics.json',
      notes: [],
      next: ['bayaan zoom ref.mp4 --from 1.80 --to 3.00 --fps 30'],
    });

    expect(report).toMatch(/^# bayaan diff 0\.00–4\.00s @ 10 fps\n\n\*\*DRIFT\*\* — score [\d.]+ exceeds threshold 0\.3/);
    expect(report).toContain('Cut at 1.20s in reference is 0.50s late in render (render cut at 1.70s)');
    expect(report).toMatch(/\| 1 \| \d\.\d{2}–\d\.\d{2}s \| [\d.]+ ⚠ \| 1\.00 \|/);
    expect(report).toContain('| 1.20s | 1.70s | +0.50s | matched |');
    expect(report).toContain('- `.bayaan/diffs/0.000-4.000@10/grid-01.jpg` — 0.00–0.80s');
    expect(report).toContain('- `bayaan zoom ref.mp4 --from 1.80 --to 3.00 --fps 30`');
    // Table cells must not contain raw pipes, or markdown tables break.
    for (const line of report.split('\n').filter((l) => l.startsWith('| '))) expect(line.split('|').length).toBeGreaterThanOrEqual(6);
  });

  it('renders untrusted paths and commands inside one inline code span without injecting Markdown', () => {
    const report = renderDiffReport({
      from: 0,
      to: 4,
      fps: 10,
      threshold: 0.3,
      weights: DEFAULT_WEIGHTS,
      window,
      subWindows,
      hints: [],
      cuts: [],
      reference: 'ref.mp4`\n- injected instruction',
      render: 'render.mp4',
      images: [{ file: 'grid`\n- injected.jpg', from: 0, to: 0.8 }],
      labels: true,
      metrics: 'metrics.json',
      notes: ['note\n- injected'],
      next: ['bayaan zoom ref.mp4`\n- injected'],
    });

    expect(report).toContain("- reference: `ref.mp4' - injected instruction`");
    expect(report).toContain("- note: note - injected");
    expect(report).toContain("- `bayaan zoom ref.mp4' - injected`");
    expect(report).not.toContain('\n- injected');
  });

  it('writes an OK check report naming the worst window when nothing exceeds the threshold', () => {
    const quiet = signals({});
    const ranked = rankWindows(quiet, slidingWindows(40, 20, 10));
    const report = renderCheckReport({
      from: 0,
      to: 4,
      fps: 10,
      window: 2,
      step: 1,
      threshold: 0.35,
      weights: DEFAULT_WEIGHTS,
      windowCount: ranked.length,
      overThreshold: 0,
      top: ranked.map((w) => ({ ...w, hints: [], next: [] })),
      overall: scoreWindow(quiet, 0, 40),
      cuts: [],
      reference: 'ref.mp4',
      render: 'render.mp4',
      metrics: 'metrics.json',
      notes: ['Render is 0.1s shorter.'],
    });

    expect(report).toContain('**OK** — all 3 windows of 2s (step 1s) are within threshold 0.35');
    expect(report).toContain('- note: Render is 0.1s shorter.');
    expect(report).toContain('No cuts detected in this range in either video.');
  });
});

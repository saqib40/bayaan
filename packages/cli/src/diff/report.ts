import type { CutEvent } from './cuts.js';
import type { Hint } from './hints.js';
import type { ComponentName, DriftWeights, WindowScore } from './metrics.js';

export interface ReportImage {
  file: string;
  from: number;
  to: number;
}

export interface DiffReportModel {
  from: number;
  to: number;
  fps: number;
  threshold: number;
  weights: DriftWeights;
  window: WindowScore;
  subWindows: WindowScore[];
  hints: Hint[];
  cuts: CutEvent[];
  reference: string;
  render: string;
  images: ReportImage[];
  labels: boolean;
  metrics: string;
  notes: string[];
  next: string[];
}

export interface CheckReportModel {
  from: number;
  to: number;
  fps: number;
  window: number;
  step: number;
  threshold: number;
  weights: DriftWeights;
  windowCount: number;
  overThreshold: number;
  top: (WindowScore & { hints: Hint[]; next: string[] })[];
  overall: WindowScore;
  cuts: CutEvent[];
  reference: string;
  render: string;
  metrics: string;
  notes: string[];
}

const COMPONENTS: ComponentName[] = ['cuts', 'motion', 'luma', 'palette', 'ssim'];
const sec = (value: number) => `${value.toFixed(2)}s`;

/**
 * Renders untrusted text (paths, suggested commands) inside an inline code span without letting it close
 * the span or start a new Markdown line. Reports are read by a coding agent, so metadata is data, not instructions.
 */
function inlineCode(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/`/g, "'");
}
const span = (from: number, to: number) => `${from.toFixed(2)}–${to.toFixed(2)}s`;
const fix = (value: number | null, digits = 2) => (value === null ? 'n/a' : value.toFixed(digits));

/** One-line, numeric description of a component, e.g. `cuts 0.80 (2 matched, 1 missing, max offset 0.50s)`. */
export function describeComponent(name: ComponentName, window: WindowScore): string {
  const c = window.components;
  switch (name) {
    case 'cuts':
      return (
        `cuts ${fix(c.cuts.score)} (${c.cuts.matched} matched, ${c.cuts.missing} missing, ${c.cuts.extra} extra` +
        `${c.cuts.maxAbsOffset === null ? '' : `, max offset ${sec(c.cuts.maxAbsOffset)}`})`
      );
    case 'motion':
      return `motion ${fix(c.motion.score)} (energy ref ${fix(c.motion.refMean)} vs render ${fix(c.motion.renderMean)}, mean abs Δ ${fix(c.motion.meanAbsDelta)}, correlation ${fix(c.motion.correlation)})`;
    case 'luma':
      return `luma ${fix(c.luma.score)} (level correlation ${fix(c.luma.correlation)}, change correlation ${fix(c.luma.changeCorrelation)}; mean ref ${fix(c.luma.refMean, 1)} vs render ${fix(c.luma.renderMean, 1)})`;
    case 'palette':
      return `palette ${fix(c.palette.score)} (colour-change correlation ${fix(c.palette.changeCorrelation)}; mean dominant-colour distance ${fix(c.palette.meanDistance)})`;
    case 'ssim':
      return `ssim ${fix(c.ssim.score)} (mean SSIM ${fix(c.ssim.mean)}, min ${fix(c.ssim.min)})`;
  }
}

function scoreTable(window: WindowScore, weights: DriftWeights): string[] {
  return [
    '| component | score | weight | weighted | detail |',
    '|---|---|---|---|---|',
    ...COMPONENTS.map((name) => {
      const score = window.components[name].score;
      return `| ${name} | ${fix(score)} | ${weights[name]} | ${fix(score * weights[name], 3)} | ${describeComponent(name, window).replace(/^\w+ [\d.]+ /, '')} |`;
    }),
    `| **total** | **${fix(window.score, 3)}** | | | |`,
  ];
}

function windowTable(windows: readonly WindowScore[], threshold: number): string[] {
  return [
    '| rank | range | score | cuts | motion | luma | palette | ssim | main issue |',
    '|---|---|---|---|---|---|---|---|---|',
    ...windows.map((w, i) => {
      const c = w.components;
      const flag = w.score > threshold ? ' ⚠' : '';
      return `| ${i + 1} | ${span(w.from, w.to)} | ${fix(w.score, 3)}${flag} | ${fix(c.cuts.score)} | ${fix(c.motion.score)} | ${fix(c.luma.score)} | ${fix(c.palette.score)} | ${fix(c.ssim.score)} | ${w.score > 0 ? describeComponent(w.main, w) : 'none'} |`;
    }),
  ];
}

function cutTable(cuts: readonly CutEvent[]): string[] {
  if (cuts.length === 0) return ['No cuts detected in this range in either video.'];
  return [
    '| reference | render | offset | status |',
    '|---|---|---|---|',
    ...cuts.map((c) => `| ${c.ref === null ? '—' : sec(c.ref)} | ${c.render === null ? '—' : sec(c.render)} | ${c.offset === null ? '—' : `${c.offset > 0 ? '+' : ''}${c.offset.toFixed(2)}s`} | ${c.status} |`),
  ];
}

function hintList(hints: readonly Hint[]): string[] {
  return hints.length === 0 ? ['- No specific issue found.'] : hints.map((h) => `- ${h.message}`);
}

function diffVerdict(model: DiffReportModel): string {
  const { window, threshold } = model;
  const worst = model.subWindows[0];
  const range = span(model.from, model.to);
  if (window.score > threshold) {
    return (
      `**DRIFT** — score ${fix(window.score, 3)} exceeds threshold ${threshold} for ${range}. ` +
      `Biggest contributor: ${describeComponent(window.main, window)}. ` +
      (worst ? `Worst sub-window: ${span(worst.from, worst.to)} (score ${fix(worst.score, 3)}, ${worst.main}). ` : '') +
      (model.hints[0] ? `Top issue: ${model.hints[0].message} ` : '') +
      'Zoom into the worst sub-window, fix the composition, re-render and re-run this diff.'
    );
  }
  return (
    `**OK** — score ${fix(window.score, 3)} is within threshold ${threshold} for ${range}. ` +
    (model.hints[0] ? `Largest remaining difference: ${model.hints[0].message} ` : 'No structural difference stands out. ') +
    'This range can be treated as matched.'
  );
}

export function renderDiffReport(model: DiffReportModel): string {
  const lines = [
    `# bayaan diff ${span(model.from, model.to)} @ ${model.fps} fps`,
    '',
    diffVerdict(model),
    '',
    `- reference: \`${inlineCode(model.reference)}\``,
    `- render: \`${inlineCode(model.render)}\``,
    `- metrics: \`${inlineCode(model.metrics)}\``,
    ...model.notes.map((note) => `- note: ${inlineCode(note)}`),
    '',
    '## Score',
    '',
    ...scoreTable(model.window, model.weights),
    '',
    '## Worst sub-windows',
    '',
    ...windowTable(model.subWindows, model.threshold),
    '',
    '## Hints',
    '',
    ...hintList(model.hints),
    '',
    '## Cuts',
    '',
    ...cutTable(model.cuts),
    '',
    '## Side-by-side images',
    '',
    `Each pair is reference (left) | render (right)${model.labels ? ', labelled with the reference timestamp' : ' (no timestamp labels: ffmpeg drawtext unavailable)'}.`,
    '',
    ...(model.images.length === 0 ? ['- (none)'] : model.images.map((image) => `- \`${inlineCode(image.file)}\` — ${span(image.from, image.to)}`)),
    '',
    '## Next',
    '',
    ...model.next.map((command) => `- \`${inlineCode(command)}\``),
    '',
  ];
  return lines.join('\n');
}

function checkVerdict(model: CheckReportModel): string {
  const worst = model.top[0];
  const windows = `${model.windowCount} windows of ${model.window}s (step ${model.step}s)`;
  if (worst && model.overThreshold > 0) {
    return (
      `**DRIFT** — ${model.overThreshold} of ${windows} exceed threshold ${model.threshold}. ` +
      `Worst: ${span(worst.from, worst.to)} (score ${fix(worst.score, 3)}; ${describeComponent(worst.main, worst)}). ` +
      (worst.hints[0] ? `Top issue there: ${worst.hints[0].message} ` : '') +
      'Repair ranges in the order below, one at a time: diff the range, zoom into the reference, fix, re-diff.'
    );
  }
  return (
    `**OK** — all ${windows} are within threshold ${model.threshold} (worst ${worst ? `${span(worst.from, worst.to)} at ${fix(worst.score, 3)}` : 'n/a'}; ` +
    `overall score ${fix(model.overall.score, 3)}). The render matches the reference structurally.`
  );
}

export function renderCheckReport(model: CheckReportModel): string {
  const lines = [
    `# bayaan check ${span(model.from, model.to)} @ ${model.fps} fps`,
    '',
    checkVerdict(model),
    '',
    `- reference: \`${inlineCode(model.reference)}\``,
    `- render: \`${inlineCode(model.render)}\``,
    `- metrics: \`${inlineCode(model.metrics)}\``,
    ...model.notes.map((note) => `- note: ${inlineCode(note)}`),
    '',
    '## Worst windows',
    '',
    ...windowTable(model.top, model.threshold),
    '',
  ];
  for (const [index, window] of model.top.entries()) {
    lines.push(`### ${index + 1}. ${span(window.from, window.to)} — score ${fix(window.score, 3)}`, '');
    lines.push(...hintList(window.hints), '');
    lines.push(...window.next.map((command) => `- next: \`${inlineCode(command)}\``), '');
  }
  lines.push('## Whole video', '', ...scoreTable(model.overall, model.weights), '', '## Cuts', '', ...cutTable(model.cuts), '');
  return lines.join('\n');
}

import { parseTimelineSource, type TimelineNumber } from '../audio/timeline.js';
import { BayaanError } from '../errors.js';

export interface RipplePlan {
  source: string;
  fps: number;
  oldDuration: number;
  newDuration: number;
  delta: number;
  changes: Array<{
    id: string;
    kind: 'scene' | 'act';
    from: number;
    durationInFrames: number;
    newFrom: number;
    newDurationInFrames: number;
  }>;
  movedBeats: number;
  removedBeats: number;
}

export interface RollPlan extends RipplePlan {
  scene: string;
  nextScene: string;
  fromFrame: number;
  toFrame: number;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(source: string, edits: Edit[]): string {
  if (!edits.length) return source;
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    parts.push(source.slice(cursor, start), text);
    cursor = end;
  }
  parts.push(source.slice(cursor));
  return parts.join('');
}

/** Only replace the numeric tokens belonging to changed timing fields. */
function editRanges(ranges: ReturnType<typeof parseTimelineSource>['ranges'], shift: (edge: number) => number) {
  const edits: Edit[] = [];
  function replace(literal: TimelineNumber, value: number) {
    if (literal.value !== value) edits.push({ start: literal.start, end: literal.end, text: String(value) });
  }

  const changes: RipplePlan['changes'] = [];
  let previousEnd = 0;
  for (const [id, range] of ranges) {
    const { kind } = range;
    const from = range.from.value;
    const durationInFrames = range.durationInFrames.value;
    const end = from + durationInFrames;
    if (kind === 'scene') {
      if (from < previousEnd) throw new BayaanError(`Overlapping or unordered scenes in timeline.ts at "${id}"`);
      previousEnd = end;
    }
    const newFrom = shift(from);
    const newDurationInFrames = shift(end) - newFrom;
    if (newDurationInFrames <= 0) {
      throw new BayaanError(`Edit would collapse ${kind} "${id}" to zero or fewer frames`);
    }
    if (newFrom === from && newDurationInFrames === durationInFrames) continue;
    changes.push({ id, kind, from, durationInFrames, newFrom, newDurationInFrames });
    replace(range.from, newFrom);
    replace(range.durationInFrames, newDurationInFrames);
  }

  return { edits, changes, replace };
}

/** Move one shared edge without moving the composition clock, beat grid or unrelated edges. */
export function planRoll(source: string, fromFrame: number, toFrame: number): RollPlan {
  if (![fromFrame, toFrame].every(frame => Number.isSafeInteger(frame) && frame > 0)) {
    throw new BayaanError('Specify positive whole frames for --from-frame and --to-frame.');
  }
  const { fps, durationInFrames, ranges } = parseTimelineSource(source);
  const scenes = [...ranges].filter(([, range]) => range.kind === 'scene');
  const index = scenes.findIndex(([, range]) => range.from.value === fromFrame);
  const left = scenes[index - 1];
  const right = scenes[index];
  if (!left || !right || left[1].from.value + left[1].durationInFrames.value !== fromFrame) {
    throw new BayaanError(`No shared scene boundary at frame ${fromFrame}. Check the current timeline for gaps or stale timing.`);
  }
  const end = fromFrame + right[1].durationInFrames.value;
  if (toFrame <= left[1].from.value || toFrame >= end) {
    throw new BayaanError(`Target must be between frames ${left[1].from.value + 1} and ${end - 1} to keep both scenes nonempty.`);
  }
  const { edits, changes } = editRanges(ranges, edge => edge === fromFrame ? toFrame : edge);
  return {
    source: applyEdits(source, edits), fps, scene: left[0], nextScene: right[0], fromFrame, toFrame,
    oldDuration: durationInFrames.value, newDuration: durationInFrames.value,
    delta: toFrame - fromFrame, changes, movedBeats: 0, removedBeats: 0,
  };
}

/** Resize one scene at its tail, preserving gaps and the half-open timing of downstream events. */
export function planRipple(source: string, scene: string, frames: number): RipplePlan {
  if (!Number.isSafeInteger(frames) || frames <= 0) {
    throw new BayaanError('Scene duration must be a positive safe integer number of frames');
  }
  const { fps, durationInFrames: duration, ranges, beats } = parseTimelineSource(source);
  const selected = ranges.get(scene);
  if (selected?.kind !== 'scene') throw new BayaanError(`Unknown timeline scene "${scene}"`);
  const oldDuration = duration.value;
  const delta = frames - selected.durationInFrames.value;
  const newDuration = oldDuration + delta;
  if (!Number.isSafeInteger(newDuration)) throw new BayaanError('Ripple would exceed the safe integer frame limit');
  const oldEnd = selected.from.value + selected.durationInFrames.value;
  const newEnd = oldEnd + delta;
  const { edits, changes, replace } = editRanges(ranges, edge =>
    edge >= oldEnd ? edge + delta : Math.min(edge, newEnd));
  replace(duration, newDuration);

  let movedBeats = 0;
  let removedBeats = 0;
  for (const [index, beat] of beats.entries()) {
    if (beat.value >= oldEnd && delta !== 0) {
      replace(beat, beat.value + delta);
      movedBeats++;
    } else if (beat.value >= newEnd && beat.value < oldEnd) {
      // Remove only the number and one separator, leaving comments and line breaks intact.
      // For a removed prefix take the following comma; otherwise take the preceding one.
      const comma = index === removedBeats ? beat.comma : beats[index - 1]!.comma;
      edits.push({ start: beat.start, end: beat.end, text: '' });
      if (comma !== undefined) {
        let end = comma + 1;
        while (source[end] === ' ' || source[end] === '\t') end++;
        edits.push({ start: comma, end, text: '' });
      }
      removedBeats++;
    }
  }
  return { source: applyEdits(source, edits), fps, oldDuration, newDuration, delta, changes, movedBeats, removedBeats };
}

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

  // All input edges lie in [0, oldDuration], so the shifted edges fit in newDuration.
  function shift(edge: number): number {
    return edge >= oldEnd ? edge + delta : Math.min(edge, newEnd);
  }

  const edits: Edit[] = [];
  function replace(literal: TimelineNumber, value: number) {
    if (literal.value !== value) edits.push({ start: literal.start, end: literal.end, text: String(value) });
  }

  replace(duration, newDuration);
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
    if (kind === 'act' && newDurationInFrames === 0) {
      throw new BayaanError(`Ripple would collapse act "${id}" to zero frames`);
    }
    if (newFrom === from && newDurationInFrames === durationInFrames) continue;
    changes.push({ id, kind, from, durationInFrames, newFrom, newDurationInFrames });
    replace(range.from, newFrom);
    replace(range.durationInFrames, newDurationInFrames);
  }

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

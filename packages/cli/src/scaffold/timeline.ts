import type { Beat } from '../analysis/beats.js';
import type { Scene } from '../analysis/scenes.js';
import { roundSeconds } from '../media/time.js';

/** Used when the reference reports no usable frame rate (e.g. a broken stream). */
export const FALLBACK_FPS = 30;

export interface TimelineScene {
  /** Position in the generated timeline (0-based). */
  index: number;
  /** Stable identifier used in generated code: scene01, scene02, … */
  id: string;
  /** Index of the first reference scene (scenes.json) covered by this entry. */
  refIndex: number;
  from: number;
  durationInFrames: number;
  /** [start, end) of the reference range in seconds. */
  refRange: [number, number];
}

export interface Timeline {
  fps: number;
  durationInFrames: number;
  scenes: TimelineScene[];
  /** Beat onsets in composition frames, ascending and unique, all inside the composition. */
  beats: number[];
}

/**
 * Composition fps for a reference frame rate: near-integer rates (e.g. 25.0001) snap to the integer,
 * fractional broadcast rates such as 29.97 are kept to 3 decimals so frames stay aligned with time.
 */
export function compositionFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return FALLBACK_FPS;
  const rounded = Math.round(fps);
  return Math.abs(fps - rounded) < 0.01 ? rounded : roundSeconds(fps, 3);
}

export function sceneId(index: number): string {
  return `scene${String(index + 1).padStart(2, '0')}`;
}

/**
 * Converts detected scenes (seconds) into contiguous frame ranges at `fps`. Boundaries are rounded to
 * the nearest frame; the first scene starts at frame 0 and the last ends exactly at the composition
 * duration. A scene that would start on the same frame as the previous entry (cuts less than a frame
 * apart) or at/after the end is merged into that entry by widening its `refRange`, so every entry is at
 * least one frame long. Zero cuts yield one scene.
 */
export function buildTimeline(input: {
  scenes: readonly Pick<Scene, 'start' | 'end'>[];
  beats: readonly Pick<Beat, 'time'>[];
  fps: number;
  duration: number;
}): Timeline {
  const fps = compositionFps(input.fps);
  const duration = Math.max(0, input.duration);
  const durationInFrames = Math.max(1, Math.round(duration * fps));

  const sorted = [...input.scenes].sort((a, b) => a.start - b.start);
  const refScenes = sorted.length > 0 ? sorted : [{ start: 0, end: duration }];

  const entries: Omit<TimelineScene, 'index' | 'id' | 'durationInFrames'>[] = [];
  refScenes.forEach((scene, refIndex) => {
    const from = entries.length === 0 ? 0 : Math.round(scene.start * fps);
    const previous = entries.at(-1);
    if (previous && (from <= previous.from || from >= durationInFrames)) {
      previous.refRange[1] = roundSeconds(Math.max(previous.refRange[1], scene.end));
      return;
    }
    const start = entries.length === 0 ? 0 : scene.start;
    entries.push({ refIndex, from, refRange: [roundSeconds(start), roundSeconds(scene.end)] });
  });

  const last = entries.at(-1);
  if (last) last.refRange[1] = roundSeconds(Math.max(last.refRange[1], duration));

  const scenes = entries.map((entry, index) => {
    const end = entries[index + 1]?.from ?? durationInFrames;
    return { index, id: sceneId(index), ...entry, durationInFrames: end - entry.from };
  });

  const beats = [...new Set(input.beats.map((beat) => Math.round(beat.time * fps)))]
    .filter((frame) => frame >= 0 && frame < durationInFrames)
    .sort((a, b) => a - b);

  return { fps, durationInFrames, scenes, beats };
}

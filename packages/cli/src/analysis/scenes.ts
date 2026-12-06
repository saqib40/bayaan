import { z } from 'zod';
import { parseMetadataPrint } from '../media/metadata.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { CropBox } from './crop.js';

export const sceneCutSchema = z.object({ time: z.number(), score: z.number().nullable() });
export const sceneSchema = z.object({
  index: z.number().int(),
  start: z.number(),
  end: z.number(),
  duration: z.number(),
  /** Score of the cut that starts this scene; null for the first scene. */
  cutScore: z.number().nullable(),
});
export const scenesFileSchema = z.object({
  threshold: z.number(),
  duration: z.number(),
  cuts: z.array(sceneCutSchema),
  scenes: z.array(sceneSchema),
});

export type SceneCut = z.infer<typeof sceneCutSchema>;
export type Scene = z.infer<typeof sceneSchema>;
export type ScenesFile = z.infer<typeof scenesFileSchema>;

/**
 * Parses cut times and scores from `select='gt(scene,T)',metadata=print` output. `showinfo` output
 * (which carries no score) is accepted as well, yielding `score: null`.
 */
export function parseSceneCuts(text: string): SceneCut[] {
  return parseMetadataPrint(text).map((frame) => {
    const score = frame.values['lavfi.scene_score'];
    return { time: roundSeconds(frame.ptsTime), score: score === undefined ? null : roundSeconds(Number(score)) };
  });
}

/** Turns cut times into contiguous scenes covering [0, duration]. Cuts outside (0, duration) are dropped. */
export function buildScenes(cuts: readonly SceneCut[], duration: number): Scene[] {
  const inside = [...cuts]
    .filter((cut) => cut.time > 0 && cut.time < duration)
    .sort((a, b) => a.time - b.time)
    .filter((cut, i, sorted) => i === 0 || cut.time !== sorted[i - 1]?.time);
  const starts: SceneCut[] = [{ time: 0, score: null }, ...inside];
  return starts.map((cut, index) => {
    const end = starts[index + 1]?.time ?? duration;
    return {
      index,
      start: cut.time,
      end: roundSeconds(end),
      duration: roundSeconds(end - cut.time),
      cutScore: cut.score,
    };
  });
}

export async function detectScenes(
  tools: MediaTools,
  input: string,
  options: { threshold: number; duration: number; crop?: CropBox | null },
): Promise<ScenesFile> {
  const selectFilter = `select='gt(scene,${options.threshold})',metadata=print:file=-`;
  const vf = options.crop
    ? `crop=${options.crop.width}:${options.crop.height}:${options.crop.x}:${options.crop.y},${selectFilter}`
    : selectFilter;
  const result = await runFfmpeg(
    tools,
    ['-i', input, '-map', '0:v:0', '-an', '-vf', vf, '-f', 'null', '-'],
    'detecting scene cuts',
  );
  const cuts = parseSceneCuts(result.stdout).filter((cut) => cut.time > 0 && cut.time < options.duration);
  return scenesFileSchema.parse({
    threshold: options.threshold,
    duration: options.duration,
    cuts,
    scenes: buildScenes(cuts, options.duration),
  });
}

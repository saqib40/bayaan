import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { projectFile } from '../audio/licenses.js';
import { parseAudioTimeline } from '../audio/timeline.js';
import { updateSourceDurations } from '../audio/voice-alignment.js';
import { BayaanError } from '../errors.js';
import { withProjectEdit } from '../timeline/project-edit.js';
import { planRipple } from '../timeline/ripple.js';
import { audioBuildSchema, audioConfigSchema, audioOutputs, stageAudio } from './audio-build.js';

const timelineFile = 'src/timeline.ts';
const defaultConfig = '.bayaan/audio.json';

export interface RetimeOptions {
  project?: string;
  scene: string;
  frames?: number;
  seconds?: number;
  config?: string;
  dryRun?: boolean;
}

export const retimeResultSchema = z.object({
  ok: z.literal(true),
  scene: z.string(),
  dryRun: z.boolean(),
  fps: z.number(),
  oldDuration: z.int(),
  newDuration: z.int(),
  delta: z.int(),
  changes: z.array(z.object({
    id: z.string(), kind: z.enum(['scene', 'act']),
    from: z.int(), durationInFrames: z.int(), newFrom: z.int(), newDurationInFrames: z.int(),
  })),
  movedBeats: z.int(),
  removedBeats: z.int(),
  audio: audioBuildSchema.nullable(),
  files: z.array(z.string()),
  warnings: z.array(z.string()),
});

export async function retimeTimeline(options: RetimeOptions) {
  const { scene, dryRun = false, config = defaultConfig } = options;
  if ((options.frames === undefined) === (options.seconds === undefined)) {
    throw new BayaanError('Specify exactly one of --frames or --seconds (new scene duration).');
  }
  const root = path.resolve(options.project ?? '.');
  return withProjectEdit(root, dryRun, async edit => {
    const original = await edit.read(timelineFile);
    const frames = options.frames ?? Math.round(options.seconds! * parseAudioTimeline(original).fps);
    const { source, ...plan } = planRipple(original, scene, frames);
    const files: string[] = [];
    const warnings: string[] = [];
    let audio = null;
    if (plan.delta !== 0) {
      if (plan.removedBeats) warnings.push(`Trim removes ${plan.removedBeats} beat(s) inside the deleted tail.`);
      const hasConfig = existsSync(projectFile(root, config));
      if (!hasConfig && options.config !== undefined) throw new BayaanError(`Missing audio recipe: ${config}`);
      if (!hasConfig && audioOutputs.some(file => file.endsWith('.wav') && existsSync(projectFile(root, file)))) {
        throw new BayaanError(`Found generated audio without ${config}. Supply --config to avoid stale stems.`);
      }
      if (hasConfig) {
        const text = await edit.read(config);
        const recipe: z.input<typeof audioConfigSchema> = JSON.parse(text);
        const parsed = audioConfigSchema.parse(recipe);
        if (recipe.ducking && parsed.ducking) {
          const previous = parsed.ducking.sourceDurations;
          const next = updateSourceDurations(previous, scene, frames - plan.delta, frames);
          if (next !== previous) {
            if (next.length) recipe.ducking.sourceDurations = next;
            else delete recipe.ducking.sourceDurations;
            parsed.ducking.sourceDurations = next;
            await edit.replace(config, `${JSON.stringify(recipe, null, 2)}\n`);
            files.push(config);
          }
          if (plan.delta < 0) warnings.push('Shortening a scene can cut dialogue. Listen across the edit.');
        }
        audio = await stageAudio(edit, root, config, parsed, source);
        files.push(...audioOutputs);
        warnings.push(...audio.warnings);
      } else {
        warnings.push(`No ${defaultConfig}; only timeline timing will change. Check separately timed media.`);
      }
      await edit.replace(timelineFile, source);
      files.push(timelineFile);
    }
    return retimeResultSchema.parse({ ok: true, scene, dryRun, ...plan, audio, files, warnings });
  });
}

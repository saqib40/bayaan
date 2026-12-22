import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { projectFile } from '../audio/licenses.js';
import { parseAudioTimeline } from '../audio/timeline.js';
import { updateSourceDurations } from '../audio/voice-alignment.js';
import { BayaanError } from '../errors.js';
import { withProjectEdit } from '../timeline/project-edit.js';
import { planRipple, planRoll } from '../timeline/ripple.js';
import { audioBuildSchema, audioConfigSchema, audioOutputs, stageAudio } from './audio-build.js';

const timelineFile = 'src/timeline.ts';
const defaultConfig = '.bayaan/audio.json';

interface EditOptions {
  project?: string;
  config?: string;
  dryRun?: boolean;
}

export interface RetimeOptions extends EditOptions {
  scene: string;
  frames?: number;
  seconds?: number;
}

export interface RollOptions extends EditOptions {
  fromFrame: number;
  toFrame: number;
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

export const rollResultSchema = retimeResultSchema.extend({
  nextScene: z.string(),
  fromFrame: z.int(),
  toFrame: z.int(),
});

export async function retimeTimeline(options: RetimeOptions) {
  if ((options.frames === undefined) === (options.seconds === undefined)) {
    throw new BayaanError('Specify exactly one of --frames or --seconds (new scene duration).');
  }
  return editTimeline(options, retimeResultSchema);
}

export async function rollTimeline(options: RollOptions) {
  return editTimeline(options, rollResultSchema);
}

function editTimeline<T>(options: RetimeOptions | RollOptions, schema: z.ZodType<T>) {
  const { dryRun = false, config = defaultConfig } = options;
  const root = path.resolve(options.project ?? '.');
  return withProjectEdit(root, dryRun, async edit => {
    const original = await edit.read(timelineFile);
    const { source, ...plan } = 'fromFrame' in options
      ? planRoll(original, options.fromFrame, options.toFrame)
      : { scene: options.scene, ...planRipple(original, options.scene,
        options.frames ?? Math.round(options.seconds! * parseAudioTimeline(original).fps)) };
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
        if ('fromFrame' in plan) {
          // A previous ripple can pin a voice splice to an edge that is about to move.
          // Reusing that mapping would silently shift dialogue on a fixed clock.
          const splice = parsed.ducking?.sourceDurations?.find(entry => plan.changes.some(c => c.id === entry.scene));
          if (splice) {
            throw new BayaanError(`Roll affects a voice splice at "${splice.scene}". Align voice sources to the current timeline before rolling this cut.`);
          }
        } else if (recipe.ducking && parsed.ducking) {
          const previous = parsed.ducking.sourceDurations;
          const selected = plan.changes.find(c => c.id === plan.scene)!;
          const next = updateSourceDurations(previous, plan.scene, selected.durationInFrames, selected.newDurationInFrames);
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
    return schema.parse({ ok: true, dryRun, ...plan, audio, files, warnings });
  });
}

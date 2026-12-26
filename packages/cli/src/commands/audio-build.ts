import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { licenseSchema, projectFile, recordAudioLicenses } from '../audio/licenses.js';
import { masterAudio, masterSchema, measurementSchema } from '../audio/master.js';
import { addSection, duckMusic, duckingSchema, planScore, RATE, sectionSchema } from '../audio/score.js';
import { isSampleSfxCue, renderSfxStem, sfxSchema } from '../audio/sfx.js';
import { parseAudioTimeline, type AudioTimeline } from '../audio/timeline.js';
import { voiceAlignment } from '../audio/voice-alignment.js';
import { DEFAULT_EDIT_CONFIG, loadEditGraph, type ResolvedEdit } from '../edit/schema.js';
import { BayaanError } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe } from '../ffmpeg/resolve.js';
import { exec } from '../ffmpeg/run.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import { assertNoSymlinkWithin } from '../safety.js';
import { withProjectEdit, type ProjectEdit } from '../timeline/project-edit.js';
import { loadAndSnapEditBeats, snappedCutSchema, type SnappedCut } from './composite.js';

export const audioConfigSchema = z.strictObject({
  music: z.strictObject({
    src: z.string().min(1),
    sections: z.array(sectionSchema).min(1),
    license: licenseSchema.optional(),
  }).optional(),
  sfx: z.array(sfxSchema).default([]),
  ducking: duckingSchema.optional(),
  master: masterSchema.optional(),
}).refine(
  (cfg) => cfg.music !== undefined || cfg.sfx.length > 0 || cfg.ducking !== undefined,
  { message: 'Audio recipe must specify at least one of "music", "sfx", or "ducking".' },
);

const files = {
  bed: 'public/audio/score_bed.wav',
  sfx: 'public/audio/sfx_stem.wav',
  mix: 'public/audio/mix.wav',
};
export const audioOutputs = [...Object.values(files), '.bayaan/audio-licenses.json', '.bayaan/CREDITS.md'];
export const audioBuildSchema = z.object({
  ok: z.literal(true),
  files: z.object({ bed: z.string(), sfx: z.string(), mix: z.string() }),
  sampleRate: z.number(),
  samples: z.number(),
  sfxChannels: z.union([z.literal(1), z.literal(2)]).optional(),
  sections: z.array(z.object({ act: z.string(), startSample: z.number(), endSample: z.number() })),
  ducking: z.object({ activeSeconds: z.number(), voiceOverMusicDb: z.number().nullable() }).optional(),
  measured: measurementSchema.optional(),
  snappedCuts: z.array(snappedCutSchema).optional(),
  warnings: z.array(z.string()),
});

function sourcePath(root: string, file: string) {
  if (Object.values(files).some(f => f.toLowerCase() === file.toLowerCase()) || /^public\/audio\/reference\./i.test(file)) {
    throw new BayaanError(`Choose an original source, not a generated stem or timing guide: ${file}`);
  }
  return projectFile(root, file);
}

/** Only the final '*' of a filename prefix is a wildcard. Never expand through a shell. */
async function voiceFiles(root: string, patterns: string[]) {
  const matches = new Set<string>();
  for (const pattern of patterns) {
    const file = pattern.includes('/') ? pattern : `public/audio/${pattern}`;
    if (!file.endsWith('*')) {
      matches.add(sourcePath(root, file));
      continue;
    }
    const dir = path.posix.dirname(file);
    const prefix = path.posix.basename(file).slice(0, -1);
    if (!prefix || prefix.includes('*')) throw new BayaanError(`Expected a voice prefix like vo_*: ${pattern}`);
    const directory = path.resolve(root, dir);
    await assertNoSymlinkWithin(root, directory, 'read');
    const names = (await readdir(directory)).sort().filter(name =>
      name.startsWith(prefix) && /\.(wav|flac|mp3|m4a|aac|ogg|opus)$/i.test(name));
    if (!names.length) throw new BayaanError(`No voice stems matched ${pattern}.`);
    for (const name of names) matches.add(sourcePath(root, `${dir}/${name}`));
  }
  return matches;
}

async function decode(tools: MediaTools, temp: string, name: string, file: string, samples: number, offset = 0, hz?: number) {
  const raw = path.join(temp, `${name}.f32`);
  const filters = [`aresample=${RATE}`, `atrim=end_sample=${samples}`];
  if (hz) filters.push(`lowpass=f=${hz}`);
  await runFfmpeg(tools, [
    '-protocol_whitelist', 'file', '-ss', String(offset), '-i', file, '-map', '0:a:0', '-ac', '2',
    '-af', filters.join(','), '-f', 'f32le', raw,
  ], 'decoding audio section');
  const buffer = await readFile(raw);
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
}

async function writeStem(tools: MediaTools, temp: string, file: string, pcm: Float32Array, channels: number,
  warnings: string[], master?: z.infer<typeof masterSchema>) {
  const raw = path.join(temp, `${path.basename(file, '.wav')}.f32`);
  await writeFile(raw, pcm);
  const args = ['-f', 'f32le', '-ar', String(RATE), '-ac', String(channels), '-i', raw, '-c:a', 'pcm_s24le'];
  if (master) return masterAudio(tools, args, file, 0, master, warnings, pcm.length / channels);
  let peak = 0;
  for (const value of pcm) peak = Math.max(peak, Math.abs(value));
  if (peak > 1) {
    args.push('-af', `volume=${0.99 / peak}`);
    warnings.push(`Reduced ${path.basename(file)} gain to avoid sample clipping.`);
  }
  await runFfmpeg(tools, [...args, file], 'writing audio stem');
}

/**
 * Converts a resolved `.bayaan/edit.json` graph into an AudioTimeline keyed by clip IDs.
 * Clamps each act's end frame to the next clip's timeline start frame so `transitionIn` dissolves
 * never cause overlapping score sections in `planScore()` and total frames never overshoot.
 */
export function editGraphToAudioTimeline(editGraph: ResolvedEdit): AudioTimeline {
  const fps = editGraph.fps;
  const durationInFrames = Math.max(1, Math.round(editGraph.durationS * fps));
  const ranges = new Map<string, { from: number; durationInFrames: number }>();
  for (let i = 0; i < editGraph.clips.length; i++) {
    const clip = editGraph.clips[i]!;
    const nextClip = editGraph.clips[i + 1];
    const from = Math.max(0, Math.min(durationInFrames - 1, Math.round(clip.timelineStartS * fps)));
    const rawEnd = Math.min(durationInFrames, Math.max(from + 1, Math.round(clip.timelineEndS * fps)));
    const end = nextClip
      ? Math.max(from + 1, Math.min(rawEnd, Math.round(nextClip.timelineStartS * fps)))
      : durationInFrames;
    ranges.set(clip.id, {
      from,
      durationInFrames: Math.max(1, end - from),
    });
  }
  return { fps, durationInFrames, ranges };
}

export interface AudioBuildOptions {
  edit?: string;
  snapBeats?: string;
  snapTolerance?: number | string;
}

export async function buildAudio(
  configPath = '.bayaan/audio.json',
  projectDir = process.cwd(),
  options: AudioBuildOptions = {},
) {
  const root = path.resolve(projectDir);
  return withProjectEdit(root, false, async edit => {
    const config = audioConfigSchema.parse(JSON.parse(await edit.read(configPath)));
    if (options.edit !== undefined) {
      let resolved = await loadEditGraph(root, options.edit);
      let snappedCuts: SnappedCut[] | undefined;
      if (options.snapBeats !== undefined) {
        const snapped = await loadAndSnapEditBeats(resolved, {
          beatsFile: options.snapBeats,
          tolerance: options.snapTolerance,
          projectDir: root,
        });
        resolved = snapped.edit;
        snappedCuts = snapped.snappedCuts;
      }
      return stageAudio(edit, root, configPath, config, editGraphToAudioTimeline(resolved), snappedCuts);
    }
    let timelineSource: string | undefined;
    try {
      timelineSource = await edit.read('src/timeline.ts');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        // Footage-first fallback: if no Remotion src/timeline.ts exists, try .bayaan/edit.json.
        let resolved = await loadEditGraph(root, DEFAULT_EDIT_CONFIG).catch(() => null);
        if (resolved) {
          let snappedCuts: SnappedCut[] | undefined;
          if (options.snapBeats !== undefined) {
            const snapped = await loadAndSnapEditBeats(resolved, {
              beatsFile: options.snapBeats,
              tolerance: options.snapTolerance,
              projectDir: root,
            });
            resolved = snapped.edit;
            snappedCuts = snapped.snappedCuts;
          }
          return stageAudio(edit, root, configPath, config, editGraphToAudioTimeline(resolved), snappedCuts);
        }
      }
      throw error;
    }
    if (options.snapBeats !== undefined) {
      throw new BayaanError(
        '--snap-beats requires `--edit <file>` (or `.bayaan/edit.json`); it cannot be used with Remotion `src/timeline.ts`.',
      );
    }
    return stageAudio(edit, root, configPath, config, timelineSource);
  });
}

/** Render against proposed timeline text or resolved edit graph timeline, without exposing a partial edit to Remotion. */
export async function stageAudio(
  edit: ProjectEdit,
  root: string,
  configPath: string,
  config: z.infer<typeof audioConfigSchema>,
  timelineSourceOrModel: string | AudioTimeline,
  snappedCuts?: SnappedCut[],
) {
  const timeline = typeof timelineSourceOrModel === 'string' ? parseAudioTimeline(timelineSourceOrModel) : timelineSourceOrModel;
  const samples = Math.round(timeline.durationInFrames * RATE / timeline.fps);
  if (samples < 1 || samples > 600 * RATE) throw new BayaanError('Audio builds support up to 10 minutes per composition.');
  const musicSource = config.music ? sourcePath(root, config.music.src) : undefined;
  const voices = config.ducking ? await voiceFiles(root, config.ducking.under) : new Set<string>();
  if (musicSource && voices.has(musicSource)) throw new BayaanError('The music source cannot also be a voice stem.');
  const plan = config.music ? planScore(timeline, config.music.sections) : [];
  const warnings: string[] = [];
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
  const tools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec };
  const destinations = audioOutputs.map(file => projectFile(root, file));
  if ((musicSource && destinations.includes(musicSource)) || destinations.includes(projectFile(root, configPath))) {
    throw new BayaanError('Audio inputs cannot be generated outputs.');
  }
  const { temp } = edit;
  const staged = (file: string) => path.join(temp, path.basename(file));
  let decodeIdx = 0;

  const sfxSampleCues = config.sfx.filter(isSampleSfxCue);
  const warnedMp3 = new Set<string>();
  for (const cue of sfxSampleCues) {
    const resolved = sourcePath(root, cue.src);
    if (destinations.includes(resolved)) throw new BayaanError('Audio inputs cannot be generated outputs.');
    if (/\.mp3$/i.test(cue.src) && ffmpeg.source === 'bundled' && !warnedMp3.has(cue.src)) {
      warnedMp3.add(cue.src);
      warnings.push(`MP3 SFX sample "${cue.src}" decoded with bundled ffmpeg may have ~25ms priming offset; prefer WAV/FLAC for tight hits.`);
    }
  }
  if (config.ducking && !config.music) {
    warnings.push('Ducking is configured without a music bed; voice stems will be mixed without ducking any music.');
  }

  const sfx = await renderSfxStem(config.sfx, timeline, RATE, async ({ src, srcStartS, maxSamples }) => {
    const resolved = sourcePath(root, src);
    return decode(tools, temp, `sfx-${decodeIdx++}`, resolved, maxSamples, srcStartS);
  });

  const bed = new Float32Array(samples * 2);
  if (musicSource) {
    for (const item of plan) {
      if (item.mode === 'silence') continue;
      const clip = await decode(tools, temp, `bed-${decodeIdx++}`, musicSource, item.stop - item.start + item.tail, item.srcStart, item.lowpassHz);
      addSection(bed, clip, item);
    }
  }
  const mix = new Float32Array(bed.length);
  let ducking;
  if (config.ducking) {
    const alignment = voiceAlignment(timeline, config.ducking.sourceDurations, RATE);
    for (const voice of voices) {
      alignment.add(mix, await decode(tools, temp, `vo-${decodeIdx++}`, voice, alignment.samples));
    }
    ducking = duckMusic(bed, mix, config.ducking);
    if (!ducking.activeSeconds) warnings.push('No voice activity exceeded the ducking threshold.');
    if (ducking.voiceOverMusicDb !== null && ducking.voiceOverMusicDb < 6) {
      warnings.push(`Voice is only ${ducking.voiceOverMusicDb} dB above music during speech; check for masking.`);
    }
    // A low-pass filter has a tail; preserve exact silence at explicit edits.
    for (const item of plan) bed.fill(0, 2 * (item.mode === 'silence' ? item.start : item.stop), 2 * item.end);
  }
  if (sfx.channels === 1) {
    for (let i = 0; i < mix.length; i++) mix[i] = mix[i]! + bed[i]! + sfx.pcm[Math.floor(i / 2)]!;
  } else {
    for (let i = 0; i < mix.length; i++) mix[i] = mix[i]! + bed[i]! + sfx.pcm[i]!;
  }
  await writeStem(tools, temp, staged(files.bed), bed, 2, warnings);
  await writeStem(tools, temp, staged(files.sfx), sfx.pcm, sfx.channels, warnings);
  const measured = await writeStem(tools, temp, staged(files.mix), mix, 2, warnings, config.master);
  warnings.push(...await recordAudioLicenses(root, {
    ...(config.music ? { music: { src: config.music.src, license: config.music.license } } : {}),
    ...(sfxSampleCues.length ? { sfxSamples: sfxSampleCues.map((cue) => ({ src: cue.src, license: cue.license })) } : {}),
  }, temp));
  for (const file of audioOutputs) edit.publish(file, staged(file));
  return audioBuildSchema.parse({
    ok: true, files, samples, sampleRate: RATE, sfxChannels: sfx.channels, ducking, measured, warnings,
    ...(snappedCuts !== undefined ? { snappedCuts } : {}),
    sections: plan.map(({ act, start, end }) => ({ act, startSample: start, endSample: end })),
  });
}

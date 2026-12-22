import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { licenseSchema, projectFile, recordMusicLicense } from '../audio/licenses.js';
import { masterAudio, masterSchema, measurementSchema } from '../audio/master.js';
import { addSection, duckMusic, duckingSchema, planScore, RATE, sectionSchema } from '../audio/score.js';
import { renderSfx, sfxSchema } from '../audio/sfx.js';
import { parseAudioTimeline } from '../audio/timeline.js';
import { voiceAlignment } from '../audio/voice-alignment.js';
import { BayaanError } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe } from '../ffmpeg/resolve.js';
import { exec } from '../ffmpeg/run.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import { assertNoSymlinkWithin } from '../safety.js';
import { withProjectEdit, type ProjectEdit } from '../timeline/project-edit.js';

export const audioConfigSchema = z.strictObject({
  music: z.strictObject({
    src: z.string().min(1),
    sections: z.array(sectionSchema).min(1),
    license: licenseSchema.optional(),
  }),
  sfx: z.array(sfxSchema).default([]),
  ducking: duckingSchema.optional(),
  master: masterSchema.optional(),
});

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
  sections: z.array(z.object({ act: z.string(), startSample: z.number(), endSample: z.number() })),
  ducking: z.object({ activeSeconds: z.number(), voiceOverMusicDb: z.number().nullable() }).optional(),
  measured: measurementSchema.optional(),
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

async function decode(tools: MediaTools, temp: string, file: string, samples: number, offset = 0, hz?: number) {
  const raw = path.join(temp, 'clip.f32');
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
  const raw = path.join(temp, 'stem.f32');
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

export async function buildAudio(configPath = '.bayaan/audio.json', projectDir = process.cwd()) {
  const root = path.resolve(projectDir);
  return withProjectEdit(root, false, async edit => {
    const config = audioConfigSchema.parse(JSON.parse(await edit.read(configPath)));
    return stageAudio(edit, root, configPath, config, await edit.read('src/timeline.ts'));
  });
}

/** Render against proposed timeline text, without exposing a partial edit to Remotion. */
export async function stageAudio(edit: ProjectEdit, root: string, configPath: string,
  config: z.infer<typeof audioConfigSchema>, timelineSource: string) {
  const timeline = parseAudioTimeline(timelineSource);
  const samples = Math.round(timeline.durationInFrames * RATE / timeline.fps);
  if (samples < 1 || samples > 600 * RATE) throw new BayaanError('Audio builds support up to 10 minutes per composition.');
  const source = sourcePath(root, config.music.src);
  const voices = config.ducking ? await voiceFiles(root, config.ducking.under) : new Set<string>();
  if (voices.has(source)) throw new BayaanError('The music source cannot also be a voice stem.');
  const plan = planScore(timeline, config.music.sections);
  const sfx = renderSfx(config.sfx, timeline, RATE);
  const warnings: string[] = [];
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(), resolveFfprobe()]);
  const tools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec };
  const destinations = audioOutputs.map(file => projectFile(root, file));
  if (destinations.includes(source) || destinations.includes(projectFile(root, configPath))) {
    throw new BayaanError('Audio inputs cannot be generated outputs.');
  }
  const { temp } = edit;
  const staged = (file: string) => path.join(temp, path.basename(file));
  const bed = new Float32Array(samples * 2);
  for (const item of plan) {
    if (item.mode === 'silence') continue;
    const clip = await decode(tools, temp, source, item.stop - item.start + item.tail, item.srcStart, item.lowpassHz);
    addSection(bed, clip, item);
  }
  const mix = new Float32Array(bed.length);
  let ducking;
  if (config.ducking) {
    const alignment = voiceAlignment(timeline, config.ducking.sourceDurations, RATE);
    for (const voice of voices) {
      alignment.add(mix, await decode(tools, temp, voice, alignment.samples));
    }
    ducking = duckMusic(bed, mix, config.ducking);
    if (!ducking.activeSeconds) warnings.push('No voice activity exceeded the ducking threshold.');
    if (ducking.voiceOverMusicDb !== null && ducking.voiceOverMusicDb < 6) {
      warnings.push(`Voice is only ${ducking.voiceOverMusicDb} dB above music during speech; check for masking.`);
    }
    // A low-pass filter has a tail; preserve exact silence at explicit edits.
    for (const item of plan) bed.fill(0, 2 * (item.mode === 'silence' ? item.start : item.stop), 2 * item.end);
  }
  for (let i = 0; i < mix.length; i++) mix[i] = mix[i]! + bed[i]! + sfx[Math.floor(i / 2)]!;
  await writeStem(tools, temp, staged(files.bed), bed, 2, warnings);
  await writeStem(tools, temp, staged(files.sfx), sfx, 1, warnings);
  const measured = await writeStem(tools, temp, staged(files.mix), mix, 2, warnings, config.master);
  warnings.push(...await recordMusicLicense(root, config.music.src, config.music.license, temp));
  for (const file of audioOutputs) edit.publish(file, staged(file));
  return audioBuildSchema.parse({
    ok: true, files, samples, sampleRate: RATE, ducking, measured, warnings,
    sections: plan.map(({ act, start, end }) => ({ act, startSample: start, endSample: end })),
  });
}

import { stat, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { detectBeats } from '../analysis/beats.js';
import { cropBoxSchema, detectCropBox } from '../analysis/crop.js';
import { buildPalette, sampleFrames } from '../analysis/palette.js';
import { detectScenes } from '../analysis/scenes.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { exec as defaultExec, type ExecFn } from '../ffmpeg/run.js';
import { buildContactSheet } from '../media/contact-sheet.js';
import { extractFrames } from '../media/frames.js';
import { mediaInfoSchema, probeMedia } from '../media/probe.js';
import type { MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin } from '../safety.js';
import { SOURCE_SIDECAR, displayPath, referenceDir, referenceNameFor, slugify } from '../workspace.js';
import { transcribeMedia } from './transcribe.js';

export const DEFAULT_ANALYZE_FPS = 4;
export const DEFAULT_SCENE_THRESHOLD = 0.3;
const MAX_CONTACT_SHEET_TILES = 36;

export const analyzeOptionsSchema = z.object({
  fps: z.coerce.number().positive().max(120).default(DEFAULT_ANALYZE_FPS),
  name: z.string().optional(),
  sceneThreshold: z.coerce.number().gt(0).lt(1).default(DEFAULT_SCENE_THRESHOLD),
  withTranscript: z.boolean().optional(),
});

export type AnalyzeOptions = z.input<typeof analyzeOptionsSchema>;

export const metaFileSchema = mediaInfoSchema.extend({
  name: z.string(),
  source: z.string(),
  crop: cropBoxSchema.nullable().optional(),
});
export type MetaFile = z.infer<typeof metaFileSchema>;

export const analyzeResultSchema = z.object({
  ok: z.literal(true),
  name: z.string(),
  video: z.string(),
  directory: z.string(),
  meta: z.object({
    duration: z.number(),
    fps: z.number(),
    width: z.number(),
    height: z.number(),
    audioStreams: z.number().int(),
  }),
  crop: cropBoxSchema.nullable().optional(),
  files: z.object({
    meta: z.string(),
    frames: z.string(),
    scenes: z.string(),
    beats: z.string(),
    palette: z.string(),
    contactSheet: z.string(),
  }),
  counts: z.object({
    frames: z.number().int(),
    scenes: z.number().int(),
    cuts: z.number().int(),
    beats: z.number().int(),
  }),
  analysisFps: z.number(),
  sceneThreshold: z.number(),
  bpm: z.number().nullable(),
  transcript: z.string().nullable().optional(),
});

export type AnalyzeResult = z.infer<typeof analyzeResultSchema>;

export interface AnalyzeDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function resolveName(video: string, name: string | undefined): string {
  if (name === undefined) return referenceNameFor(video);
  const slug = slugify(name);
  if (!slug) throw new BayaanError(`--name "${name}" must contain at least one letter or digit.`);
  return slug;
}

/** Rejects HTTP(S) URLs early with an actionable local-file message, then verifies `video` is a regular file. */
export async function assertLocalVideoInput(rawInput: string, resolvedPath: string): Promise<void> {
  if (/^(https?:\/\/|www\.)/i.test(rawInput.trim())) {
    throw new BayaanError(
      `Bayaan only analyzes local video files, not URLs (${rawInput}). Download the clip locally first, then pass its file path.`,
    );
  }
  const info = await stat(resolvedPath).catch(() => undefined);
  if (!info?.isFile()) throw new BayaanError(`Video not found: ${resolvedPath}`);
}

export function resolveReferenceName(video: string, name: string | undefined): string {
  return resolveName(video, name);
}

/** Analyzes a reference video into `.bayaan/reference/<name>/`, overwriting any previous analysis. */
export async function analyzeVideo(
  video: string,
  rawOptions: AnalyzeOptions = {},
  overrides: Partial<AnalyzeDeps> = {},
): Promise<AnalyzeResult> {
  const deps: AnalyzeDeps = { cwd: process.cwd(), exec: defaultExec, resolve: {}, ...overrides };
  const parsed = analyzeOptionsSchema.safeParse(rawOptions);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BayaanError(`Invalid option ${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid value'}`);
  }
  const options = parsed.data;
  const input = path.resolve(deps.cwd, video);
  await assertLocalVideoInput(video, input);
  const name = resolveName(video, options.name);

  const resolveDeps = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const dir = referenceDir(name, deps.cwd);
  await assertNoSymlinkWithin(deps.cwd, dir, 'write');
  await mkdir(dir, { recursive: true });
  const files = {
    meta: path.join(dir, 'meta.json'),
    frames: path.join(dir, 'frames', String(options.fps)),
    scenes: path.join(dir, 'scenes.json'),
    beats: path.join(dir, 'beats.json'),
    palette: path.join(dir, 'palette.json'),
    contactSheet: path.join(dir, 'contact-sheet.jpg'),
  };

  const info = await probeMedia(tools, input);
  // The absolute path stays in an ignored sidecar so the tracked meta.json can be committed without
  // leaking the user's home directory or reference filename.
  const sidecar = path.join(dir, SOURCE_SIDECAR);
  await assertNoSymlinkWithin(dir, sidecar, 'write');
  await writeFile(sidecar, `${input}\n`, 'utf8');

  // Frames from earlier runs (possibly at another fps) are stale once the reference is re-analyzed.
  const framesRoot = path.join(dir, 'frames');
  await assertNoSymlinkWithin(dir, framesRoot, 'delete');
  await rm(framesRoot, { recursive: true, force: true });

  const cropPromise = detectCropBox(tools, input, {
    width: info.width,
    height: info.height,
    duration: info.duration,
  });
  const [crop, frames, scenes, beats, samples] = await Promise.all([
    cropPromise,
    extractFrames(tools, input, files.frames, { fps: options.fps }),
    cropPromise.then((detectedCrop) =>
      detectScenes(tools, input, { threshold: options.sceneThreshold, duration: info.duration, crop: detectedCrop }),
    ),
    detectBeats(tools, input, info.audioStreams[0]?.index ?? null),
    sampleFrames(tools, input, path.join(dir, '.palette-samples.rgb'), options.fps),
  ]);

  await Promise.all([
    writeJson(files.meta, metaFileSchema.parse({ name, source: path.basename(input), ...info, crop })),
    writeJson(files.scenes, scenes),
    writeJson(files.beats, beats),
    writeJson(files.palette, buildPalette(samples, scenes.scenes, options.fps)),
    buildContactSheet(tools, input, files.contactSheet, {
      duration: info.duration,
      tiles: Math.min(MAX_CONTACT_SHEET_TILES, Math.max(1, frames.length)),
    }),
  ]);

  let transcriptPath: string | null | undefined;
  if (options.withTranscript && info.audioStreams.length > 0) {
    const tx = await transcribeMedia(
      input,
      { out: path.join(dir, 'transcript.json') },
      { cwd: deps.cwd, exec: deps.exec, resolve: deps.resolve },
    );
    transcriptPath = tx.skipped ? null : tx.json;
  }

  const rel = (target: string) => displayPath(target, deps.cwd);
  return analyzeResultSchema.parse({
    ok: true,
    name,
    video: input,
    directory: rel(dir),
    meta: {
      duration: info.duration,
      fps: info.fps,
      width: info.width,
      height: info.height,
      audioStreams: info.audioStreams.length,
    },
    crop,
    files: Object.fromEntries(Object.entries(files).map(([key, value]) => [key, rel(value)])),
    counts: {
      frames: frames.length,
      scenes: scenes.scenes.length,
      cuts: scenes.cuts.length,
      beats: beats.beats.length,
    },
    analysisFps: options.fps,
    sceneThreshold: options.sceneThreshold,
    bpm: beats.bpm,
    ...(options.withTranscript ? { transcript: transcriptPath ?? null } : {}),
  });
}

export async function runAnalyze(
  output: Output,
  video: string,
  options: AnalyzeOptions,
  overrides: Partial<AnalyzeDeps> = {},
): Promise<ExitCodeValue> {
  const result = await analyzeVideo(video, options, {
    ...overrides,
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  const { meta, counts, files } = result;
  output.result(result);
  output.info(`Analyzed ${path.basename(result.video)} → ${result.directory}/`);
  if (options.name !== undefined && options.name !== result.name) {
    output.info(`  name     "${options.name}" → "${result.name}" (slugified for .bayaan/reference/)`);
  }
  output.info(
    `  meta     ${meta.duration}s · ${meta.fps} fps · ${meta.width}x${meta.height} · ` +
      `${meta.audioStreams} audio stream${meta.audioStreams === 1 ? '' : 's'}`,
  );
  if (result.crop) {
    output.info(
      `  crop     ${result.crop.width}x${result.crop.height}+${result.crop.x}+${result.crop.y} ` +
        '(active content area; scene cuts scored inside crop)',
    );
  }
  output.info(`  frames   ${counts.frames} @ ${result.analysisFps} fps → ${files.frames}/`);
  output.info(`  scenes   ${counts.scenes} (${counts.cuts} cuts, threshold ${result.sceneThreshold}) → ${files.scenes}`);
  output.info(
    `  beats    ${counts.beats}${result.bpm ? ` (~${result.bpm} bpm)` : ''}` +
      `${meta.audioStreams === 0 ? ' (no audio)' : ''} → ${files.beats}`,
  );
  output.info(`  palette  ${counts.scenes} scene${counts.scenes === 1 ? '' : 's'} → ${files.palette}`);
  output.info(`  overview ${files.contactSheet}`);
  if (result.transcript) {
    output.info(`  speech   ${result.transcript}`);
  } else if (options.withTranscript) {
    output.info('  speech   skipped (no STT provider configured or no audio stream)');
  }
  if (counts.cuts === 0 && meta.duration > 5) {
    output.info(
      `  tip      no cuts detected at threshold ${result.sceneThreshold}; try \`--scene-threshold 0.2\` for subtle transitions.`,
    );
  } else if (counts.cuts >= 3 && meta.duration / Math.max(1, counts.scenes) < 0.6 && result.analysisFps < 8) {
    output.info(`  tip      fast cuts detected; consider re-running with \`--fps 8\` so short shots are not skipped.`);
  }
  return ExitCode.Ok;
}

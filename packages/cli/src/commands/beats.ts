import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { audioDynamicsSchema, beatSchema, detectBeats } from '../analysis/beats.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import type { MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export interface BeatsOptions {
  /** Optional output JSON path (e.g. `.bayaan/beats.json`) inside the project directory. */
  out?: string;
  /** Project directory used to resolve `--out` and fallback relative media paths (default: cwd). */
  project?: string;
}

export interface BeatsDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

export const beatsCommandResultSchema = z.object({
  ok: z.literal(true),
  media: z.string(),
  out: z.string().optional(),
  method: z.literal('energy-envelope'),
  audioStream: z.number().int(),
  windowSeconds: z.number(),
  bpm: z.number().nullable(),
  beatCount: z.number().int().min(0),
  beats: z.array(beatSchema),
  dynamics: audioDynamicsSchema.optional(),
});

export type BeatsCommandResult = z.infer<typeof beatsCommandResultSchema>;

const ffprobeAudioStreamsSchema = z.looseObject({
  streams: z
    .array(
      z.looseObject({
        index: z.number().int(),
        codec_type: z.string().optional(),
      }),
    )
    .default([]),
});

async function probeFirstAudioStreamIndex(tools: MediaTools, inputPath: string, rawInput: string): Promise<number> {
  const probe = await tools.exec(tools.ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=index,codec_type',
    '-print_format',
    'json',
    inputPath,
  ]);
  if (probe.exitCode !== 0) {
    throw new BayaanError(
      `ffprobe could not read "${rawInput}": ${probe.stderr.trim() || `exit ${probe.exitCode}`}`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(probe.stdout);
  } catch {
    throw new BayaanError('ffprobe returned output that is not valid JSON.');
  }
  const parsed = ffprobeAudioStreamsSchema.safeParse(raw);
  const audioStream = parsed.success
    ? parsed.data.streams.find((s) => s.codec_type === undefined || s.codec_type === 'audio')
    : undefined;
  if (!audioStream) {
    throw new BayaanError(`Input media has no audio stream: ${rawInput}`);
  }
  return audioStream.index;
}

async function writeAtomicJson(outPath: string, payload: unknown): Promise<void> {
  await mkdir(path.dirname(outPath), { recursive: true });
  const nonce = randomBytes(6).toString('hex');
  const staged = path.join(path.dirname(outPath), `.bayaan-beats-${process.pid}-${nonce}.tmp`);
  try {
    await writeFile(staged, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await rename(staged, outPath);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Extracts beat onsets, estimated BPM, and audio dynamics from any local audio (`.wav`, `.mp3`,
 * `.m4a`, `.flac`, `.aac`, `.ogg`) or video (`.mp4`, `.mov`, `.mkv`, `.webm`) file using Bayaan's
 * energy-envelope beat detector, optionally writing a `beats.json` compatible with
 * `bayaan composite --snap-beats` and `bayaan audio build --snap-beats`.
 */
export async function detectMediaBeats(
  mediaPath: string,
  options: BeatsOptions = {},
  overrides: Partial<BeatsDeps> = {},
): Promise<BeatsCommandResult> {
  const deps: BeatsDeps = {
    cwd: process.cwd(),
    exec: createExec(),
    resolve: {},
    ...overrides,
  };

  if (/^(https?:\/\/|www\.)/i.test(mediaPath.trim())) {
    throw new BayaanError(
      `bayaan beats only analyzes local audio/video files, not URLs (${mediaPath}). Download the file locally first.`,
    );
  }

  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? deps.cwd}`);
  }

  let inputPath = path.resolve(deps.cwd, mediaPath);
  let inputStat = await stat(inputPath).catch(() => null);
  if (!inputStat?.isFile() && options.project !== undefined) {
    const projectCandidate = path.resolve(projectDir, mediaPath);
    const projectCandidateStat = await stat(projectCandidate).catch(() => null);
    if (projectCandidateStat?.isFile()) {
      inputPath = projectCandidate;
      inputStat = projectCandidateStat;
    }
  }
  if (!inputStat?.isFile()) {
    throw new BayaanError(`Media file not found: ${mediaPath}`);
  }

  let outPath: string | undefined;
  if (options.out !== undefined) {
    if (!options.out.trim()) {
      throw new BayaanError('--out must be a non-empty file path.');
    }
    outPath = path.resolve(projectDir, options.out);
    if (!isWithin(projectDir, outPath) || outPath === projectDir) {
      throw new BayaanError(
        `--out must be a file path inside the project directory (${projectDir}); got ${options.out}.`,
      );
    }
    await assertNoSymlinkWithin(projectDir, outPath, 'write');
    const existing = await stat(outPath).catch(() => null);
    if (existing?.isDirectory()) {
      throw new BayaanError(`--out must be a file path, not an existing directory: ${options.out}`);
    }
  }

  const resolveDeps = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const audioStream = await probeFirstAudioStreamIndex(tools, inputPath, mediaPath);
  const beatsFile = await detectBeats(tools, inputPath, audioStream);

  if (outPath) {
    await writeAtomicJson(outPath, beatsFile);
  }

  return beatsCommandResultSchema.parse({
    ok: true,
    media: displayPath(inputPath, deps.cwd),
    ...(outPath ? { out: displayPath(outPath, deps.cwd) } : {}),
    method: beatsFile.method,
    audioStream,
    windowSeconds: beatsFile.windowSeconds,
    bpm: beatsFile.bpm,
    beatCount: beatsFile.beats.length,
    beats: beatsFile.beats,
    ...(beatsFile.dynamics ? { dynamics: beatsFile.dynamics } : {}),
  });
}

export async function runBeats(
  mediaPath: string,
  options: BeatsOptions,
  output: Output,
  overrides: Partial<BeatsDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const loggedExec: ExecFn = (file, args, opts) =>
    baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const result = await detectMediaBeats(mediaPath, options, {
    ...overrides,
    exec: loggedExec,
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  const bpmText = result.bpm !== null ? ` (~${result.bpm} BPM)` : '';
  const outText = result.out ? ` → ${result.out}` : '';
  output.info(
    `Detected ${result.beatCount} beat${result.beatCount === 1 ? '' : 's'}${bpmText} in ${result.media}${outText}`,
  );
  return ExitCode.Ok;
}

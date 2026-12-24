import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin } from '../safety.js';
import {
  transcribeWithCustomCommand,
  transcribeWithDeepgram,
  transcribeWithSarvam,
  transcribeWithWhisperApi,
  transcribeWithWhisperCpp,
} from '../stt/adapters.js';
import {
  inspectSttReadiness,
  loadProjectEnv,
  resolveSttProvider,
  type SttProviderOption,
} from '../stt/env.js';
import {
  formatMergedTimelineMarkdown,
  formatTranscriptMarkdown,
  mergeTranscriptsToTimeline,
  parseImportedTranscript,
  transcriptSchema,
  type Transcript,
} from '../stt/transcript.js';
import { displayPath, slugify, workspaceRoot } from '../workspace.js';

export interface TranscribeOptions {
  provider?: string;
  from?: string;
  merge?: string;
  name?: string;
  normalize?: boolean;
  wordTimestamps?: boolean;
  keyterms?: string;
  out?: string;
}

export interface TranscribeDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
}

export const transcribeResultSchema = z.object({
  ok: z.literal(true),
  skipped: z.boolean(),
  provider: z.string().nullable(),
  source: z.string(),
  json: z.string().nullable(),
  markdown: z.string().nullable(),
  segments: z.number().int(),
  words: z.number().int().optional(),
  message: z.string().optional(),
});

export type TranscribeResult = z.infer<typeof transcribeResultSchema>;

/** Transcribes an audio/video file (or imports `.srt`/`.vtt`/`.json`) into canonical `.bayaan/transcripts/<name>.json` + `.md`. */
export async function transcribeMedia(
  input: string,
  options: TranscribeOptions = {},
  overrides: Partial<TranscribeDeps> = {},
): Promise<TranscribeResult> {
  const deps: TranscribeDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const sourcePath = path.resolve(deps.cwd, input);
  const relSource = displayPath(sourcePath, deps.cwd);
  const name = slugify(options.name ?? path.basename(input, path.extname(input))) || 'transcript';

  const outBase = options.out
    ? path.resolve(deps.cwd, options.out)
    : path.join(workspaceRoot(deps.cwd), 'transcripts', name);
  const jsonPath = outBase.endsWith('.json') ? outBase : `${outBase}.json`;
  const mdPath = jsonPath.replace(/\.json$/i, '.md');
  await assertNoSymlinkWithin(deps.cwd, jsonPath, 'write');
  await assertNoSymlinkWithin(deps.cwd, mdPath, 'write');

  let transcript: Transcript | undefined;

  if (options.from !== undefined) {
    const importPath = path.resolve(deps.cwd, options.from);
    if (!existsSync(importPath)) throw new BayaanError(`Transcript file not found: ${options.from}`);
    transcript = parseImportedTranscript(await readFile(importPath, 'utf8'), importPath, relSource);
  } else {
    if (!existsSync(sourcePath)) throw new BayaanError(`Media file not found: ${input}`);
    const env = loadProjectEnv(deps.cwd, deps.env);
    const readiness = inspectSttReadiness(deps.cwd, { env: deps.env });
    const provider = resolveSttProvider(options.provider as SttProviderOption | undefined, readiness);

    if (!provider) {
      return transcribeResultSchema.parse({
        ok: true,
        skipped: true,
        provider: null,
        source: relSource,
        json: null,
        markdown: null,
        segments: 0,
        message:
          'No STT provider configured. Copy `.env.example` to `.env` and add a key (or install `whisper-cli` + model), ' +
          'or pass `--from <file.srt|vtt|json>`.',
      });
    }

    const ffmpeg = await resolveFfmpeg({ exec: deps.exec, ...deps.resolve });
    const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffmpeg.path, exec: deps.exec };
    const tempDir = path.join(path.dirname(jsonPath), `.tmp-stt-${process.pid}-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });

    try {
      const isLocal = provider === 'local';
      const audioPath = path.join(tempDir, isLocal ? 'audio.wav' : 'audio.mp3');
      const args = [
        '-i', sourcePath,
        '-vn',
        '-ac', '1',
        '-ar', '16000',
        ...(options.normalize ? ['-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'] : []),
        ...(isLocal ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', '32k']),
        audioPath,
      ];
      try {
        await runFfmpeg(tools, args, 'extracting compact audio for transcription');
      } catch (error) {
        if (!isLocal) {
          // Fallback to compact 16 kHz mono WAV when libmp3lame is unavailable in ffmpeg.
          const wavPath = path.join(tempDir, 'audio.wav');
          await runFfmpeg(
            tools,
            ['-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', ...(options.normalize ? ['-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'] : []), '-c:a', 'pcm_s16le', wavPath],
            'extracting WAV audio for transcription',
          );
          const ctx = {
            source: relSource,
            audioPath: wavPath,
            tempDir,
            env,
            exec: deps.exec,
            keyterms: options.keyterms?.split(',').map((s) => s.trim()).filter(Boolean),
            wordTimestamps: options.wordTimestamps,
            whisperPath: readiness.whisperCli.path,
            whisperModel: readiness.whisperModel.path,
            fetchFn: deps.fetchFn,
          };
          transcript = await runAdapter(provider, ctx);
        } else {
          throw error;
        }
      }
      if (!transcript) {
        const ctx = {
          source: relSource,
          audioPath,
          tempDir,
          env,
          exec: deps.exec,
          keyterms: options.keyterms?.split(',').map((s) => s.trim()).filter(Boolean),
          wordTimestamps: options.wordTimestamps,
          whisperPath: readiness.whisperCli.path,
          whisperModel: readiness.whisperModel.path,
          fetchFn: deps.fetchFn,
        };
        transcript = await runAdapter(provider, ctx);
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const canonical = transcriptSchema.parse(transcript);
  await mkdir(path.dirname(jsonPath), { recursive: true });
  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(canonical, null, 2)}\n`, 'utf8'),
    writeFile(mdPath, formatTranscriptMarkdown(canonical), 'utf8'),
  ]);

  const words = canonical.segments.reduce((sum, seg) => sum + seg.words.length, 0);
  return transcribeResultSchema.parse({
    ok: true,
    skipped: false,
    provider: canonical.provider,
    source: relSource,
    json: displayPath(jsonPath, deps.cwd),
    markdown: displayPath(mdPath, deps.cwd),
    segments: canonical.segments.length,
    ...(words > 0 ? { words } : {}),
  });
}

async function runAdapter(
  provider: Exclude<Awaited<ReturnType<typeof resolveSttProvider>>, null>,
  ctx: Parameters<typeof transcribeWithWhisperCpp>[0],
): Promise<Transcript> {
  if (provider === 'local') return transcribeWithWhisperCpp(ctx);
  if (provider === 'sarvam') return transcribeWithSarvam(ctx);
  if (provider === 'deepgram') return transcribeWithDeepgram(ctx);
  if (provider === 'groq') return transcribeWithWhisperApi(ctx, 'groq');
  if (provider === 'openai') return transcribeWithWhisperApi(ctx, 'openai');
  return transcribeWithCustomCommand(ctx);
}

async function loadTranscriptForTrack(transcriptsDir: string, fileRef: string): Promise<Transcript | null> {
  const base = path.basename(fileRef, path.extname(fileRef));
  const candidates = [path.join(transcriptsDir, `${slugify(base)}.json`), path.join(transcriptsDir, `${base}.json`)];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = transcriptSchema.safeParse(JSON.parse(await readFile(candidate, 'utf8')));
      if (parsed.success) return parsed.data;
    } catch {
      // ignore invalid file
    }
  }
  return null;
}

/** Merges synced transcripts using an `offsets.json` produced by `bayaan sync`. */
export async function mergeSyncedTranscripts(
  offsetsFile: string,
  options: { name?: string; out?: string; cwd?: string } = {},
): Promise<TranscribeResult> {
  const cwd = options.cwd ?? process.cwd();
  const offsetsPath = path.resolve(cwd, offsetsFile);
  if (!existsSync(offsetsPath)) throw new BayaanError(`Offsets file not found: ${offsetsFile}`);
  const parsedOffsets = JSON.parse(await readFile(offsetsPath, 'utf8')) as {
    master?: string;
    offsets?: { file: string; offsetSeconds: number }[];
  };
  if (!parsedOffsets.master || !Array.isArray(parsedOffsets.offsets)) {
    throw new BayaanError(`Invalid offsets file "${offsetsFile}": expected { master, offsets[] }.`);
  }

  const transcriptsDir = path.join(workspaceRoot(cwd), 'transcripts');
  const entries: { track: string; offsetSeconds: number; transcript: Transcript }[] = [];
  const allRefs = [
    { file: parsedOffsets.master, offsetSeconds: 0 },
    ...parsedOffsets.offsets,
  ];
  for (const ref of allRefs) {
    const transcript = await loadTranscriptForTrack(transcriptsDir, ref.file);
    if (!transcript) continue;
    const track = slugify(path.basename(ref.file, path.extname(ref.file))) || ref.file;
    entries.push({ track, offsetSeconds: ref.offsetSeconds, transcript });
  }
  if (entries.length === 0) {
    throw new BayaanError(`No matching transcripts found under ${displayPath(transcriptsDir, cwd)} for ${offsetsFile}.`);
  }

  const timeline = mergeTranscriptsToTimeline(parsedOffsets.master, entries);
  const name = slugify(options.name ?? 'merged-timeline') || 'merged-timeline';
  const outBase = options.out ? path.resolve(cwd, options.out) : path.join(transcriptsDir, name);
  const jsonPath = outBase.endsWith('.json') ? outBase : `${outBase}.json`;
  const mdPath = jsonPath.replace(/\.json$/i, '.md');
  await assertNoSymlinkWithin(cwd, jsonPath, 'write');
  await assertNoSymlinkWithin(cwd, mdPath, 'write');
  await mkdir(path.dirname(jsonPath), { recursive: true });
  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(timeline, null, 2)}\n`, 'utf8'),
    writeFile(mdPath, formatMergedTimelineMarkdown(timeline), 'utf8'),
  ]);
  return transcribeResultSchema.parse({
    ok: true,
    skipped: false,
    provider: 'merge',
    source: displayPath(offsetsPath, cwd),
    json: displayPath(jsonPath, cwd),
    markdown: displayPath(mdPath, cwd),
    segments: timeline.segments.length,
  });
}

export async function runTranscribe(
  input: string | undefined,
  options: TranscribeOptions,
  output: Output,
  overrides: Partial<TranscribeDeps> = {},
): Promise<ExitCodeValue> {
  if (options.merge !== undefined) {
    const result = await mergeSyncedTranscripts(options.merge, {
      name: options.name,
      out: options.out,
      cwd: overrides.cwd ?? process.cwd(),
    });
    output.result(result);
    output.info(`Merged transcripts from ${result.source} → ${result.segments} segment(s)`);
    output.info(`  json     ${result.json}`);
    output.info(`  markdown ${result.markdown}`);
    return ExitCode.Ok;
  }
  if (!input) {
    throw new BayaanError('Provide an audio/video <input> path, or pass --merge <offsets.json>.');
  }
  const baseExec = overrides.exec ?? createExec();
  const result = await transcribeMedia(input, options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  if (result.skipped) {
    output.info(result.message ?? 'STT skipped (not configured).');
    return ExitCode.Ok;
  }
  output.info(`Transcribed ${result.source} via ${result.provider} → ${result.segments} segment(s)`);
  output.info(`  json     ${result.json}`);
  output.info(`  markdown ${result.markdown}`);
  return ExitCode.Ok;
}

import { readFile } from 'node:fs/promises';
import { BayaanError } from '../errors.js';
import type { ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import { buildCustomCommandArgv, parseImportedTranscript, transcriptSchema, type Transcript } from './transcript.js';

export interface AdapterContext {
  source: string;
  audioPath: string;
  tempDir: string;
  env: Record<string, string | undefined>;
  exec: ExecFn;
  keyterms?: string[];
  whisperPath?: string | null;
  whisperModel?: string | null;
  fetchFn?: typeof fetch;
}

/** Runs local `whisper-cli` (whisper.cpp) and parses its `-oj` JSON output into canonical format. */
export async function transcribeWithWhisperCpp(ctx: AdapterContext): Promise<Transcript> {
  if (!ctx.whisperPath || !ctx.whisperModel) {
    throw new BayaanError(
      'Local whisper.cpp requires both WHISPER_CPP_BIN (`whisper-cli`) and WHISPER_CPP_MODEL (`ggml-*.bin`).',
    );
  }
  const outPrefix = `${ctx.tempDir}/whisper`;
  const args = ['-m', ctx.whisperModel, '-f', ctx.audioPath, '-oj', '-of', outPrefix];
  if (ctx.keyterms && ctx.keyterms.length > 0) {
    args.push('--prompt', ctx.keyterms.join(', '));
  }
  const res = await ctx.exec(ctx.whisperPath, args);
  if (res.exitCode !== 0) {
    throw new BayaanError(`whisper-cli failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`);
  }
  const jsonPath = `${outPrefix}.json`;
  const raw = await readFile(jsonPath, 'utf8');
  const parsed = parseImportedTranscript(raw, jsonPath, ctx.source);
  return { ...parsed, provider: 'local:whisper.cpp' };
}

/** Thin REST adapter for Sarvam AI speech-to-text (no SDK dependency). */
export async function transcribeWithSarvam(ctx: AdapterContext): Promise<Transcript> {
  const apiKey = ctx.env.SARVAM_API_KEY?.trim();
  if (!apiKey) throw new BayaanError('SARVAM_API_KEY is not set.');
  const doFetch = ctx.fetchFn ?? fetch;
  const audioBytes = await readFile(ctx.audioPath);
  const sarvamModel = ctx.env.SARVAM_STT_MODEL?.trim() || 'saaras:v4';
  const form = new FormData();
  form.append('file', new Blob([audioBytes], { type: 'audio/mpeg' }), 'audio.mp3');
  form.append('model', sarvamModel);
  form.append('with_timestamps', 'true');
  if (ctx.keyterms?.length) form.append('prompt', ctx.keyterms.join(', '));

  const res = await doFetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': apiKey },
    body: form,
  });
  if (!res.ok) {
    throw new BayaanError(`Sarvam STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    transcript?: string;
    language_code?: string;
    timestamps?: { words?: string[]; start_time_seconds?: number[]; end_time_seconds?: number[] };
  };
  const words =
    data.timestamps?.words?.map((word, i) => ({
      word,
      start: roundSeconds(data.timestamps?.start_time_seconds?.[i] ?? 0),
      end: roundSeconds(data.timestamps?.end_time_seconds?.[i] ?? 0),
    })) ?? [];
  const start = words[0]?.start ?? 0;
  const end = words.at(-1)?.end ?? Math.max(start + 0.1, 0.1);
  return transcriptSchema.parse({
    source: ctx.source,
    provider: 'sarvam',
    offsetS: 0,
    language: data.language_code ?? null,
    segments: data.transcript?.trim() ? [{ start, end, speaker: null, text: data.transcript.trim(), words }] : [],
  });
}

/** Thin REST adapter for OpenAI / Groq Whisper-compatible endpoints. */
export async function transcribeWithWhisperApi(
  ctx: AdapterContext,
  kind: 'openai' | 'groq',
): Promise<Transcript> {
  const envVar = kind === 'groq' ? 'GROQ_API_KEY' : 'OPENAI_API_KEY';
  const apiKey = ctx.env[envVar]?.trim();
  if (!apiKey) throw new BayaanError(`${envVar} is not set.`);
  const url =
    kind === 'groq'
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';
  const model = kind === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1';
  const doFetch = ctx.fetchFn ?? fetch;

  const audioBytes = await readFile(ctx.audioPath);
  const form = new FormData();
  form.append('file', new Blob([audioBytes], { type: 'audio/mpeg' }), 'audio.mp3');
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  if (ctx.keyterms?.length) form.append('prompt', ctx.keyterms.join(', '));

  const res = await doFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) {
    throw new BayaanError(`${kind} STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    language?: string;
    text?: string;
    segments?: { start: number; end: number; text: string }[];
  };
  const segments =
    data.segments?.map((seg) => ({
      start: roundSeconds(seg.start),
      end: roundSeconds(seg.end),
      speaker: null,
      text: seg.text.trim(),
      words: [],
    })) ??
    (data.text?.trim() ? [{ start: 0, end: 0.1, speaker: null, text: data.text.trim(), words: [] }] : []);
  return transcriptSchema.parse({
    source: ctx.source,
    provider: `${kind}:${model}`,
    offsetS: 0,
    language: data.language ?? null,
    segments: segments.filter((s) => s.text.length > 0),
  });
}

/** Thin REST adapter for Deepgram prerecorded audio endpoint. */
export async function transcribeWithDeepgram(ctx: AdapterContext): Promise<Transcript> {
  const apiKey = ctx.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) throw new BayaanError('DEEPGRAM_API_KEY is not set.');
  const doFetch = ctx.fetchFn ?? fetch;
  const audioBytes = await readFile(ctx.audioPath);
  const url = 'https://api.deepgram.com/v1/listen?smart_format=true&utterances=true&diarize=true';

  const res = await doFetch(url, {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'audio/mpeg' },
    body: audioBytes,
  });
  if (!res.ok) {
    throw new BayaanError(`Deepgram STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    results?: {
      utterances?: { start: number; end: number; speaker?: number; transcript: string }[];
      channels?: { detected_language?: string }[];
    };
  };
  const segments =
    data.results?.utterances?.map((u) => ({
      start: roundSeconds(u.start),
      end: roundSeconds(u.end),
      speaker: u.speaker !== undefined ? String(u.speaker) : null,
      text: u.transcript.trim(),
      words: [],
    })) ?? [];
  return transcriptSchema.parse({
    source: ctx.source,
    provider: 'deepgram',
    offsetS: 0,
    language: data.results?.channels?.[0]?.detected_language ?? null,
    segments: segments.filter((s) => s.text.length > 0),
  });
}

/** Executes `BAYAAN_STT_CUSTOM_CMD` safely (no shell) with `{input}` and `{output}` argv substitution. */
export async function transcribeWithCustomCommand(ctx: AdapterContext): Promise<Transcript> {
  const template = ctx.env.BAYAAN_STT_CUSTOM_CMD?.trim();
  if (!template) throw new BayaanError('BAYAAN_STT_CUSTOM_CMD is not set.');
  const outputPath = `${ctx.tempDir}/custom-transcript.json`;
  const { command, args } = buildCustomCommandArgv(template, { input: ctx.audioPath, output: outputPath });
  const res = await ctx.exec(command, args);
  if (res.exitCode !== 0) {
    throw new BayaanError(`Custom STT command failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`);
  }
  const raw = await readFile(outputPath, 'utf8');
  const parsed = parseImportedTranscript(raw, outputPath, ctx.source);
  return { ...parsed, provider: 'custom' };
}

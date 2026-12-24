import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError } from '../errors.js';
import type { ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import { buildCustomCommandArgv, parseImportedTranscript, transcriptSchema, type Transcript, type TranscriptWord } from './transcript.js';

const STT_FETCH_TIMEOUT_MS = 120_000;

function audioUploadInfo(audioPath: string): { mime: string; filename: string } {
  const ext = path.extname(audioPath).toLowerCase();
  if (ext === '.wav') return { mime: 'audio/wav', filename: 'audio.wav' };
  if (ext === '.flac') return { mime: 'audio/flac', filename: 'audio.flac' };
  if (ext === '.ogg') return { mime: 'audio/ogg', filename: 'audio.ogg' };
  return { mime: 'audio/mpeg', filename: 'audio.mp3' };
}

/**
 * Assigns each top-level word to at most one segment by maximum temporal overlap
 * (tie-breaking on nearest segment midpoint) so boundary words are never duplicated.
 */
function partitionWordsToSegments(
  words: readonly TranscriptWord[],
  segments: readonly { start: number; end: number }[],
): TranscriptWord[][] {
  const buckets: TranscriptWord[][] = segments.map(() => []);
  if (words.length === 0 || segments.length === 0) return buckets;
  for (const word of words) {
    const wordMid = (word.start + word.end) / 2;
    let bestIdx = -1;
    let bestOverlap = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const overlap = Math.min(word.end, seg.end) - Math.max(word.start, seg.start);
      const segMid = (seg.start + seg.end) / 2;
      const dist = Math.abs(wordMid - segMid);
      if (overlap > bestOverlap || (overlap === bestOverlap && dist < bestDist)) {
        bestOverlap = overlap;
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && (bestOverlap > -0.05 || bestDist <= 0.25)) {
      buckets[bestIdx]!.push(word);
    }
  }
  return buckets;
}

export interface AdapterContext {
  source: string;
  audioPath: string;
  tempDir: string;
  env: Record<string, string | undefined>;
  exec: ExecFn;
  keyterms?: string[];
  wordTimestamps?: boolean;
  whisperPath?: string | null;
  whisperModel?: string | null;
  fetchFn?: typeof fetch;
}

/** Runs local `whisper-cli` (whisper.cpp) and parses its `-oj` / `-ojf` JSON output into canonical format. */
export async function transcribeWithWhisperCpp(ctx: AdapterContext): Promise<Transcript> {
  if (!ctx.whisperPath || !ctx.whisperModel) {
    throw new BayaanError(
      'Local whisper.cpp requires both WHISPER_CPP_BIN (`whisper-cli`) and WHISPER_CPP_MODEL (`ggml-*.bin`).',
    );
  }
  const outPrefix = path.join(ctx.tempDir, 'whisper');
  const jsonFlag = ctx.wordTimestamps ? '-ojf' : '-oj';
  const args = ['-m', ctx.whisperModel, '-f', ctx.audioPath, jsonFlag, '-of', outPrefix];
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
  const upload = audioUploadInfo(ctx.audioPath);
  const sarvamModel = ctx.env.SARVAM_STT_MODEL?.trim() || 'saaras:v4';
  const form = new FormData();
  form.append('file', new Blob([audioBytes], { type: upload.mime }), upload.filename);
  form.append('model', sarvamModel);
  form.append('with_timestamps', 'true');
  if (ctx.keyterms?.length) form.append('prompt', ctx.keyterms.join(', '));

  const res = await doFetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': apiKey },
    body: form,
    signal: AbortSignal.timeout(STT_FETCH_TIMEOUT_MS),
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
  const end = Math.max(start + 0.1, words.at(-1)?.end ?? 0);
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
  const upload = audioUploadInfo(ctx.audioPath);
  const form = new FormData();
  form.append('file', new Blob([audioBytes], { type: upload.mime }), upload.filename);
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  if (ctx.wordTimestamps) {
    form.append('timestamp_granularities[]', 'segment');
    form.append('timestamp_granularities[]', 'word');
  }
  if (ctx.keyterms?.length) form.append('prompt', ctx.keyterms.join(', '));

  const res = await doFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(STT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new BayaanError(`${kind} STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    language?: string;
    text?: string;
    words?: { word: string; start: number; end: number }[];
    segments?: { start: number; end: number; text: string; words?: { word: string; start: number; end: number }[] }[];
  };
  const topWords =
    data.words
      ?.map((w) => ({ word: w.word.trim(), start: roundSeconds(w.start), end: roundSeconds(w.end) }))
      .filter((w) => w.word) ?? [];
  const rawSegments = data.segments && data.segments.length > 0 ? data.segments : null;
  const partitioned = rawSegments
    ? partitionWordsToSegments(
        topWords,
        rawSegments.map((seg) => ({ start: roundSeconds(seg.start), end: roundSeconds(seg.end) })),
      )
    : [];
  const segments = rawSegments
    ? rawSegments.map((seg, idx) => {
        const start = roundSeconds(seg.start);
        const end = roundSeconds(seg.end);
        const segWords = seg.words?.length
          ? seg.words
              .map((w) => ({ word: w.word.trim(), start: roundSeconds(w.start), end: roundSeconds(w.end) }))
              .filter((w) => w.word)
          : (partitioned[idx] ?? []);
        return { start, end, speaker: null, text: seg.text.trim(), words: segWords };
      })
    : data.text?.trim()
      ? [{
          start: topWords[0]?.start ?? 0,
          end: Math.max((topWords[0]?.start ?? 0) + 0.1, topWords.at(-1)?.end ?? 0),
          speaker: null,
          text: data.text.trim(),
          words: topWords,
        }]
      : [];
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
  const upload = audioUploadInfo(ctx.audioPath);
  const url = 'https://api.deepgram.com/v1/listen?smart_format=true&utterances=true&diarize=true';

  const res = await doFetch(url, {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': upload.mime },
    body: audioBytes,
    signal: AbortSignal.timeout(STT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new BayaanError(`Deepgram STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    results?: {
      utterances?: {
        start: number;
        end: number;
        speaker?: number;
        transcript: string;
        words?: { word: string; punctuated_word?: string; start: number; end: number }[];
      }[];
      channels?: { detected_language?: string }[];
    };
  };
  const segments =
    data.results?.utterances?.map((u) => ({
      start: roundSeconds(u.start),
      end: roundSeconds(u.end),
      speaker: u.speaker !== undefined ? String(u.speaker) : null,
      text: u.transcript.trim(),
      words:
        u.words
          ?.map((w) => ({
            word: (w.punctuated_word ?? w.word).trim(),
            start: roundSeconds(w.start),
            end: roundSeconds(w.end),
          }))
          .filter((w) => w.word) ?? [],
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
  const outputPath = path.join(ctx.tempDir, 'custom-transcript.json');
  const { command, args } = buildCustomCommandArgv(template, { input: ctx.audioPath, output: outputPath });
  const res = await ctx.exec(command, args);
  if (res.exitCode !== 0) {
    throw new BayaanError(`Custom STT command failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`);
  }
  const raw = await readFile(outputPath, 'utf8');
  const parsed = parseImportedTranscript(raw, outputPath, ctx.source);
  return { ...parsed, provider: 'custom' };
}

import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { roundSeconds } from '../media/time.js';
import { parseSubtitles } from '../scaffold/subtitles.js';

export const transcriptWordSchema = z.object({
  word: z.string(),
  start: z.number(),
  end: z.number(),
});

export const transcriptSegmentSchema = z.object({
  start: z.number(),
  end: z.number(),
  speaker: z.string().nullable().optional(),
  text: z.string(),
  words: z.array(transcriptWordSchema).default([]),
});

export const transcriptSchema = z.object({
  source: z.string(),
  provider: z.string(),
  offsetS: z.number().default(0),
  language: z.string().nullable().default(null),
  segments: z.array(transcriptSegmentSchema),
});

export type TranscriptWord = z.infer<typeof transcriptWordSchema>;
export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;
export type Transcript = z.infer<typeof transcriptSchema>;

export interface WhisperCppToken {
  text?: string;
  offsets?: { from?: number; to?: number };
  t_dtw?: number;
}

const WHISPER_CONTROL_TOKEN = /^\[(?:_[^\]]*|BLANK_AUDIO|MUSIC|APPLAUSE|LAUGHTER|SILENCE)\]$/i;
const WHISPER_BYTE_TOKEN = /^<\|0x([0-9a-f]{2})\|>$/i;
const WHISPER_SPECIAL_TOKEN = /<\|[^|>]+\|>/g;
const STANDALONE_PUNCTUATION = /^[,.;:!?…)\]}"'»]+$/;

/**
 * Stitches `whisper-cli -ojf` subword BPE tokens into monotonic word-level `{ word, start, end }` spans,
 * decoding UTF-8 byte-fallback tokens (`<|0xHH|>`), stripping control/special tokens, keeping punctuation
 * attached without stretching timestamps across pauses, and interpolating zero-duration words.
 */
export function extractWhisperTokensToWords(
  tokens: readonly WhisperCppToken[] | undefined,
  segmentStart: number,
  segmentEnd: number,
): TranscriptWord[] {
  if (!Array.isArray(tokens) || tokens.length === 0) return [];

  // Normalize tokens first: merge consecutive `<|0xHH|>` UTF-8 byte tokens into valid UTF-8 strings.
  const normalized: { text: string; fromS: number; toS: number }[] = [];
  let pendingBytes: number[] = [];
  let pendingFrom = segmentStart;
  let pendingTo = segmentStart;
  const flushBytes = () => {
    if (pendingBytes.length === 0) return;
    normalized.push({
      text: Buffer.from(pendingBytes).toString('utf8'),
      fromS: pendingFrom,
      toS: pendingTo,
    });
    pendingBytes = [];
  };

  for (const token of tokens) {
    const rawText = String(token.text ?? '');
    const fromS = typeof token.offsets?.from === 'number' && Number.isFinite(token.offsets.from)
      ? token.offsets.from / 1000
      : segmentStart;
    const toS = typeof token.offsets?.to === 'number' && Number.isFinite(token.offsets.to)
      ? token.offsets.to / 1000
      : fromS;
    const byteMatch = WHISPER_BYTE_TOKEN.exec(rawText.trim());
    if (byteMatch) {
      if (pendingBytes.length === 0) pendingFrom = fromS;
      pendingTo = Math.max(pendingTo, toS);
      pendingBytes.push(parseInt(byteMatch[1]!, 16));
      continue;
    }
    flushBytes();
    const cleaned = rawText.replace(WHISPER_SPECIAL_TOKEN, '');
    if (!cleaned || WHISPER_CONTROL_TOKEN.test(cleaned.trim())) continue;
    normalized.push({ text: cleaned, fromS, toS });
  }
  flushBytes();

  const rawWords: { word: string; start: number; end: number }[] = [];
  let current: { word: string; start: number; end: number } | null = null;

  const flush = () => {
    if (current && current.word.trim()) {
      rawWords.push({
        word: current.word.trim(),
        start: Math.max(segmentStart, current.start),
        end: Math.min(segmentEnd, Math.max(current.start, current.end)),
      });
    }
    current = null;
  };

  for (const { text, fromS, toS } of normalized) {
    const startsWithSpace = /^\s/.test(text);
    const trimmed = text.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // Attach standalone punctuation to the active or previous word without extending end across silence.
    if (STANDALONE_PUNCTUATION.test(trimmed)) {
      if (current) {
        current.word += trimmed;
      } else if (rawWords.length > 0) {
        rawWords[rawWords.length - 1]!.word += trimmed;
      }
      continue;
    }

    const pieces = text.split(/\s+/);
    const nonEmptyPieces = pieces.filter((p) => p.length > 0);
    const tokenSpan = Math.max(0, toS - fromS);
    const tokenChars = nonEmptyPieces.reduce((sum, p) => sum + p.length, 0) || 1;
    let charOffset = 0;

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      if (i > 0 || startsWithSpace) flush();
      if (!piece) continue;
      const pieceStart = nonEmptyPieces.length > 1 ? fromS + (charOffset / tokenChars) * tokenSpan : fromS;
      const pieceEnd = nonEmptyPieces.length > 1
        ? fromS + ((charOffset + piece.length) / tokenChars) * tokenSpan
        : toS;
      charOffset += piece.length;
      if (!current) {
        current = { word: piece, start: pieceStart, end: pieceEnd };
      } else {
        current.word += piece;
        current.end = Math.max(current.end, pieceEnd);
      }
    }
  }
  flush();

  if (rawWords.length === 0) return [];
  const segSpan = Math.max(0.01, segmentEnd - segmentStart);
  const totalChars = rawWords.reduce((sum, w) => sum + Math.max(1, w.word.length), 0);
  let cursor = segmentStart;
  return rawWords.map((item, idx) => {
    let start = Math.max(cursor, item.start);
    let end = Math.max(start, item.end);
    if (end <= start) {
      const share = (Math.max(1, item.word.length) / totalChars) * segSpan;
      const nextStart = rawWords[idx + 1]?.start;
      const ceiling = nextStart !== undefined && nextStart > start ? Math.min(segmentEnd, nextStart) : segmentEnd;
      end = Math.min(ceiling, start + Math.max(0.02, share));
    }
    start = roundSeconds(Math.min(segmentEnd, start));
    end = roundSeconds(Math.min(segmentEnd, Math.max(start, end)));
    cursor = end;
    return { word: item.word, start, end };
  });
}

function formatMmSs(seconds: number): string {
  const safe = Math.max(0, seconds);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = (safe % 60).toFixed(2).padStart(5, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}` : `${String(m).padStart(2, '0')}:${s}`;
}

/** Formats a canonical transcript as compact, searchable Markdown. */
export function formatTranscriptMarkdown(transcript: Transcript): string {
  const lines = [
    `# Transcript: ${transcript.source}`,
    '',
    `- Provider: \`${transcript.provider}\``,
    `- Language: \`${transcript.language ?? 'unknown'}\``,
    `- Segments: ${transcript.segments.length}`,
    '',
  ];
  for (const seg of transcript.segments) {
    const start = formatMmSs(seg.start + transcript.offsetS);
    const end = formatMmSs(seg.end + transcript.offsetS);
    const spk = seg.speaker ? ` **[spk:${seg.speaker}]**` : '';
    lines.push(`- \`${start}–${end}\`${spk} ${seg.text}`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Imports an existing `.srt`, `.vtt`, or `.json` (canonical Bayaan or whisper.cpp JSON) transcript
 * into the canonical Bayaan transcript format.
 */
export function parseImportedTranscript(content: string, filePath: string, source: string): Transcript {
  const ext = filePath.toLowerCase().slice(filePath.lastIndexOf('.'));
  if (ext === '.srt' || ext === '.vtt') {
    const cues = parseSubtitles(content);
    return transcriptSchema.parse({
      source,
      provider: `import:${ext.slice(1)}`,
      offsetS: 0,
      language: null,
      segments: cues.map((cue) => ({ start: cue.start, end: cue.end, speaker: null, text: cue.text, words: [] })),
    });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new BayaanError(`Transcript file ${filePath} is not valid JSON.`);
  }

  const canonical = transcriptSchema.safeParse(raw);
  if (canonical.success) return { ...canonical.data, source: canonical.data.source || source };

  // Accept whisper.cpp JSON (`{ transcription: [{ offsets: { from, to }, text, tokens? }] }`).
  const obj = raw as {
    language?: string;
    result?: { language?: string };
    transcription?: {
      offsets?: { from?: number; to?: number };
      timestamps?: { from?: string; to?: string };
      text?: string;
      tokens?: WhisperCppToken[];
    }[];
    segments?: {
      start?: number;
      end?: number;
      text?: string;
      speaker?: string;
      words?: { word?: string; start?: number; end?: number }[];
    }[];
  };

  if (Array.isArray(obj.transcription)) {
    const segments = obj.transcription
      .map((item) => {
        const start = roundSeconds((item.offsets?.from ?? 0) / 1000);
        const end = roundSeconds((item.offsets?.to ?? 0) / 1000);
        const text = String(item.text ?? '').trim();
        const words = extractWhisperTokensToWords(item.tokens, start, end);
        return text && end > start ? { start, end, speaker: null, text, words } : null;
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
    return transcriptSchema.parse({
      source,
      provider: 'import:whisper-json',
      offsetS: 0,
      language: obj.result?.language ?? obj.language ?? null,
      segments,
    });
  }

  if (Array.isArray(obj.segments)) {
    const segments = obj.segments
      .map((item) => {
        const start = roundSeconds(Number(item.start ?? 0));
        const end = roundSeconds(Number(item.end ?? 0));
        const text = String(item.text ?? '').trim();
        const words = Array.isArray(item.words)
          ? item.words
              .filter((w) => typeof w.word === 'string' && w.word.trim().length > 0)
              .map((w) => ({
                word: w.word!.trim(),
                start: roundSeconds(Number(w.start ?? start)),
                end: roundSeconds(Number(w.end ?? w.start ?? end)),
              }))
          : [];
        return text && end > start ? { start, end, speaker: item.speaker ?? null, text, words } : null;
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
    return transcriptSchema.parse({
      source,
      provider: 'import:json',
      offsetS: 0,
      language: obj.language ?? null,
      segments,
    });
  }

  throw new BayaanError(`Unsupported transcript JSON format in ${filePath}.`);
}

/**
 * Splits a custom command template into argv tokens respecting single/double quotes and substitutes
 * `{input}` and `{output}` safely without invoking a shell.
 */
export function buildCustomCommandArgv(
  template: string,
  vars: { input: string; output: string },
): { command: string; args: string[] } {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of template.matchAll(regex)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? '';
    tokens.push(raw.replaceAll('{input}', vars.input).replaceAll('{output}', vars.output));
  }
  const [command, ...args] = tokens;
  if (!command) throw new BayaanError('BAYAAN_STT_CUSTOM_CMD is empty.');
  return { command, args };
}

export const mergedSegmentSchema = z.object({
  track: z.string(),
  start: z.number(),
  end: z.number(),
  speaker: z.string().nullable().optional(),
  text: z.string(),
  words: z.array(transcriptWordSchema).optional(),
});

export const mergedTimelineSchema = z.object({
  version: z.literal(1),
  convention: z.literal('master_time = local_time + offsetSeconds'),
  master: z.string(),
  tracks: z.array(z.object({ track: z.string(), source: z.string(), offsetSeconds: z.number(), segments: z.number().int() })),
  segments: z.array(mergedSegmentSchema),
});

export type MergedSegment = z.infer<typeof mergedSegmentSchema>;
export type MergedTimeline = z.infer<typeof mergedTimelineSchema>;

/** Combines multiple canonical transcripts onto one master clock using `offsets.json` entries. */
export function mergeTranscriptsToTimeline(
  master: string,
  entries: readonly { track: string; offsetSeconds: number; transcript: Transcript }[],
): MergedTimeline {
  const segments: MergedSegment[] = [];
  const tracks: MergedTimeline['tracks'] = [];
  for (const entry of entries) {
    tracks.push({
      track: entry.track,
      source: entry.transcript.source,
      offsetSeconds: entry.offsetSeconds,
      segments: entry.transcript.segments.length,
    });
    for (const seg of entry.transcript.segments) {
      const start = roundSeconds(Math.max(0, seg.start + entry.offsetSeconds));
      const end = roundSeconds(Math.max(start, seg.end + entry.offsetSeconds));
      const words = seg.words.length > 0
        ? seg.words.map((w) => {
            const ws = roundSeconds(Math.max(0, w.start + entry.offsetSeconds));
            const we = roundSeconds(Math.max(ws, w.end + entry.offsetSeconds));
            return { word: w.word, start: ws, end: we };
          })
        : undefined;
      segments.push({ track: entry.track, start, end, speaker: seg.speaker ?? null, text: seg.text, ...(words ? { words } : {}) });
    }
  }
  segments.sort((a, b) => a.start - b.start || a.end - b.end || a.track.localeCompare(b.track));
  return mergedTimelineSchema.parse({
    version: 1,
    convention: 'master_time = local_time + offsetSeconds',
    master,
    tracks,
    segments,
  });
}

/** Formats a merged multi-POV timeline as compact chronological Markdown. */
export function formatMergedTimelineMarkdown(timeline: MergedTimeline): string {
  const lines = [
    `# Merged Timeline (master: ${timeline.master})`,
    '',
    `- Tracks: ${timeline.tracks.length}`,
    `- Segments: ${timeline.segments.length}`,
    `- Convention: \`${timeline.convention}\``,
    '',
  ];
  for (const seg of timeline.segments) {
    const spk = seg.speaker ? `:${seg.speaker}` : '';
    lines.push(`- \`${formatMmSs(seg.start)}–${formatMmSs(seg.end)}\` **[${seg.track}${spk}]** ${seg.text}`);
  }
  lines.push('');
  return lines.join('\n');
}

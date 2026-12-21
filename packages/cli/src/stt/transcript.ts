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

export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;
export type Transcript = z.infer<typeof transcriptSchema>;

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

  // Accept whisper.cpp JSON (`{ transcription: [{ offsets: { from, to }, text }] }`).
  const obj = raw as {
    language?: string;
    result?: { language?: string };
    transcription?: { offsets?: { from?: number; to?: number }; timestamps?: { from?: string; to?: string }; text?: string }[];
    segments?: { start?: number; end?: number; text?: string; speaker?: string }[];
  };

  if (Array.isArray(obj.transcription)) {
    const segments = obj.transcription
      .map((item) => {
        const start = roundSeconds((item.offsets?.from ?? 0) / 1000);
        const end = roundSeconds((item.offsets?.to ?? 0) / 1000);
        const text = String(item.text ?? '').trim();
        return text && end > start ? { start, end, speaker: null, text, words: [] } : null;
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
        return text && end > start ? { start, end, speaker: item.speaker ?? null, text, words: [] } : null;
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
      segments.push({ track: entry.track, start, end, speaker: seg.speaker ?? null, text: seg.text });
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

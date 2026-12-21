import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { roundSeconds } from '../media/time.js';
import type { Transcript } from '../stt/transcript.js';

export interface CaptionCueRef {
  start: number;
  end: number;
  text: string;
}

export interface CaptionComparison {
  start: number;
  end: number;
  expected: string;
  heard: string;
  similarity: number;
  status: 'ok' | 'mismatch' | 'clipped';
}

/** Parses `{ start, end, text }` entries from a generated `src/lyrics.ts` module. */
export function parseLyricsModuleCues(source: string): CaptionCueRef[] {
  const cues: CaptionCueRef[] = [];
  const regex = /\{[^{}]*\bstart:\s*([\d.]+)[^{}]*\bend:\s*([\d.]+)[^{}]*\btext:\s*("(?:\\.|[^"\\])*")[^{}]*\}/g;
  for (const match of source.matchAll(regex)) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    let text: string;
    try {
      text = JSON.parse(match[3] as string) as string;
    } catch {
      continue;
    }
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text.trim()) {
      cues.push({ start, end, text: text.trim() });
    }
  }
  return cues;
}

export function loadProjectCaptionCues(projectDir: string): CaptionCueRef[] {
  const lyricsPath = path.join(projectDir, 'src', 'lyrics.ts');
  if (!existsSync(lyricsPath)) return [];
  return parseLyricsModuleCues(readFileSync(lyricsPath, 'utf8'));
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

/** Computes bag-of-words F1 overlap similarity (`0..1`) between expected and heard text. */
export function wordOverlapSimilarity(expected: string, heard: string): number {
  const a = normalizeWords(expected);
  const b = normalizeWords(heard);
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  const remaining = new Map<string, number>();
  for (const w of b) remaining.set(w, (remaining.get(w) ?? 0) + 1);
  let matched = 0;
  for (const w of a) {
    const count = remaining.get(w) ?? 0;
    if (count > 0) {
      matched += 1;
      remaining.set(w, count - 1);
    }
  }
  return roundSeconds((2 * matched) / (a.length + b.length), 3);
}

function collectHeardText(transcript: Transcript, start: number, end: number, padS = 0.2): string {
  const lo = Math.max(0, start - padS);
  const hi = end + padS;
  const parts: string[] = [];

  for (const seg of transcript.segments) {
    const sStart = seg.start + transcript.offsetS;
    const sEnd = seg.end + transcript.offsetS;
    if (sEnd < lo || sStart > hi) continue;

    if (seg.words.length > 0) {
      for (const w of seg.words) {
        const ws = w.start + transcript.offsetS;
        const we = w.end + transcript.offsetS;
        if (we >= lo && ws <= hi) parts.push(w.word);
      }
    } else {
      parts.push(seg.text);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Compares every caption cue against a canonical transcript of the rendered MP4. */
export function compareCaptionsToTranscript(
  cues: readonly CaptionCueRef[],
  transcript: Transcript,
  mismatchThreshold = 0.5,
): CaptionComparison[] {
  return cues.map((cue) => {
    const heard = collectHeardText(transcript, cue.start, cue.end);
    const similarity = wordOverlapSimilarity(cue.text, heard);
    const expectedWords = normalizeWords(cue.text);
    const heardWords = new Set(normalizeWords(heard));
    const lastWord = expectedWords.at(-1);

    let status: CaptionComparison['status'] = 'ok';
    if (similarity < mismatchThreshold) {
      status = 'mismatch';
    } else if (expectedWords.length >= 2 && lastWord && !heardWords.has(lastWord)) {
      status = 'clipped';
    }
    return { start: cue.start, end: cue.end, expected: cue.text, heard, similarity, status };
  });
}

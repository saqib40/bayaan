import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { beatsFileSchema } from '../analysis/beats.js';
import { paletteFileSchema } from '../analysis/palette.js';
import { scenesFileSchema } from '../analysis/scenes.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { roundSeconds } from '../media/time.js';
import type { Output } from '../output.js';
import { transcriptSchema, type Transcript } from '../stt/transcript.js';
import { referenceDir, slugify, workspaceRoot } from '../workspace.js';
import { metaFileSchema } from './analyze.js';

export const compareEntrySchema = z.object({
  name: z.string(),
  duration: z.number(),
  fps: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  cuts: z.object({
    total: z.number().int(),
    first3s: z.number().int(),
    first15s: z.number().int(),
    first30s: z.number().int(),
    first60s: z.number().int(),
  }),
  avgShotSeconds: z.number(),
  avgShotFirst60s: z.number(),
  bpm: z.number().nullable(),
  silences: z.number().int(),
  palette: z.array(z.string()),
  firstSpeechAt: z.number().nullable().optional(),
  hookWps15: z.number().nullable().optional(),
  hookWps30: z.number().nullable().optional(),
});

export const compareResultSchema = z.object({
  ok: z.literal(true),
  count: z.number().int(),
  references: z.array(compareEntrySchema),
  markdown: z.string(),
});

export type CompareEntry = z.infer<typeof compareEntrySchema>;
export type CompareResult = z.infer<typeof compareResultSchema>;

export interface CompareDeps {
  cwd: string;
}

async function readOptionalJson<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function countCutsIn(cutTimes: readonly number[], maxSeconds: number): number {
  return cutTimes.filter((t) => t > 0 && t <= maxSeconds).length;
}

function averageShotIn(scenes: readonly { start: number; end: number }[], maxSeconds: number): number {
  const clipped = scenes
    .filter((s) => s.start < maxSeconds)
    .map((s) => Math.max(0, Math.min(s.end, maxSeconds) - s.start))
    .filter((d) => d > 0);
  if (clipped.length === 0) return 0;
  return roundSeconds(clipped.reduce((sum, d) => sum + d, 0) / clipped.length, 2);
}

function computeSpeechMetrics(
  transcript: Transcript | null,
  duration: number,
): { firstSpeechAt: number | null; hookWps15: number | null; hookWps30: number | null } {
  if (!transcript || transcript.segments.length === 0) {
    return { firstSpeechAt: null, hookWps15: null, hookWps30: null };
  }
  const sorted = [...transcript.segments].sort((a, b) => a.start - b.start);
  const firstSpeechAt = roundSeconds(sorted[0]!.start + transcript.offsetS, 2);

  const countWordsIn = (limit: number) => {
    let words = 0;
    for (const seg of sorted) {
      const start = seg.start + transcript.offsetS;
      const end = seg.end + transcript.offsetS;
      if (start >= limit) break;
      const tokens = seg.text.trim().split(/\s+/).filter(Boolean).length;
      if (end <= limit) {
        words += tokens;
      } else {
        const span = Math.max(0.05, end - start);
        words += tokens * ((limit - start) / span);
      }
    }
    const window = Math.max(0.1, Math.min(limit, duration));
    return roundSeconds(words / window, 2);
  };

  return {
    firstSpeechAt,
    hookWps15: countWordsIn(15),
    hookWps30: countWordsIn(30),
  };
}

/** Builds a concise Markdown table comparing analyzed references side by side. */
export function formatCompareTable(entries: readonly CompareEntry[]): string {
  const hasSpeech = entries.some((e) => e.firstSpeechAt !== null && e.firstSpeechAt !== undefined);
  const header = [
    `| Reference | Duration | Cuts (0–3 / 0–15 / 0–30 / 0–60s) | Avg shot (all / 60s) | BPM | Silences |${hasSpeech ? ' Speech (15s/30s WPS, 1st) |' : ''} Palette |`,
    `|---|---:|---:|---:|---:|---:|${hasSpeech ? '---:|' : ''}---|`,
  ];
  const rows = entries.map((entry) => {
    const speechCol = hasSpeech
      ? ` ${entry.hookWps15 === null || entry.hookWps15 === undefined ? '—' : `${entry.hookWps15.toFixed(2)}/${(entry.hookWps30 ?? 0).toFixed(2)} (${(entry.firstSpeechAt ?? 0).toFixed(1)}s)`} |`
      : '';
    return (
      `| ${entry.name} | ${entry.duration.toFixed(1)}s | ` +
      `${entry.cuts.first3s} / ${entry.cuts.first15s} / ${entry.cuts.first30s} / ${entry.cuts.first60s} | ` +
      `${entry.avgShotSeconds.toFixed(2)}s / ${entry.avgShotFirst60s.toFixed(2)}s | ` +
      `${entry.bpm === null ? '—' : entry.bpm.toFixed(1)} | ${entry.silences} |${speechCol} ` +
      `${entry.palette.slice(0, 4).join(' ')} |`
    );
  });
  return [...header, ...rows].join('\n');
}

/** Aggregates pacing, beat, silence, and palette metrics across analyzed `.bayaan/reference/*` directories. */
export async function compareReferences(
  names: readonly string[] = [],
  overrides: Partial<CompareDeps> = {},
): Promise<CompareResult> {
  const cwd = overrides.cwd ?? process.cwd();
  const refsRoot = path.join(workspaceRoot(cwd), 'reference');

  let targets: string[];
  if (names.length > 0) {
    targets = names.map((raw) => {
      const slug = slugify(raw);
      if (!slug) throw new BayaanError(`Invalid reference name "${raw}".`);
      return slug;
    });
  } else {
    const entries = await readdir(refsRoot, { withFileTypes: true }).catch(() => []);
    const found: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaStat = await stat(path.join(refsRoot, entry.name, 'meta.json')).catch(() => undefined);
      if (metaStat?.isFile()) found.push(entry.name);
    }
    targets = found.sort();
  }

  if (targets.length === 0) {
    throw new BayaanError('No analyzed references found under .bayaan/reference/. Run `bayaan analyze <video>` first.');
  }

  const references: CompareEntry[] = [];
  for (const name of targets) {
    const dir = referenceDir(name, cwd);
    const meta = await readOptionalJson(path.join(dir, 'meta.json'), metaFileSchema);
    if (!meta) throw new BayaanError(`Reference "${name}" is missing valid meta.json at ${path.join(dir, 'meta.json')}.`);
    const scenes = await readOptionalJson(path.join(dir, 'scenes.json'), scenesFileSchema);
    const beats = await readOptionalJson(path.join(dir, 'beats.json'), beatsFileSchema);
    const palette = await readOptionalJson(path.join(dir, 'palette.json'), paletteFileSchema);
    const transcript = await readOptionalJson(path.join(dir, 'transcript.json'), transcriptSchema);
    const speech = computeSpeechMetrics(transcript, meta.duration);

    const cutTimes = (scenes?.cuts ?? []).map((c) => c.time);
    const sceneList = scenes?.scenes ?? [{ start: 0, end: meta.duration }];
    references.push(
      compareEntrySchema.parse({
        name,
        duration: meta.duration,
        fps: meta.fps,
        width: meta.width,
        height: meta.height,
        cuts: {
          total: cutTimes.length,
          first3s: countCutsIn(cutTimes, 3),
          first15s: countCutsIn(cutTimes, 15),
          first30s: countCutsIn(cutTimes, 30),
          first60s: countCutsIn(cutTimes, 60),
        },
        avgShotSeconds: averageShotIn(sceneList, meta.duration),
        avgShotFirst60s: averageShotIn(sceneList, Math.min(meta.duration, 60)),
        bpm: beats?.bpm ?? null,
        silences: beats?.dynamics?.silences.length ?? 0,
        palette: (palette?.overall ?? []).slice(0, 5).map((c) => c.hex),
        ...speech,
      }),
    );
  }

  return compareResultSchema.parse({
    ok: true,
    count: references.length,
    references,
    markdown: formatCompareTable(references),
  });
}

export async function runCompare(
  names: readonly string[],
  output: Output,
  overrides: Partial<CompareDeps> = {},
): Promise<ExitCodeValue> {
  const result = await compareReferences(names, overrides);
  output.result(result);
  output.info(result.markdown);
  return ExitCode.Ok;
}

import { z } from 'zod';
import { BayaanError } from '../errors.js';

const webUrl = z.url({ protocol: /^https?$/ });
const musicResultSchema = z.object({
  title: z.string(),
  creator: z.string().nullable(),
  license: z.enum(['CC0', 'CC-BY']),
  licenseVersion: z.string().nullable(),
  licenseUrl: webUrl.nullable(),
  landingUrl: webUrl,
  attribution: z.string().nullable(),
  durationSeconds: z.number().nonnegative().nullable(),
});

export const musicSearchSchema = z.object({
  ok: z.literal(true),
  provider: z.literal('openverse'),
  query: z.string(),
  results: z.array(musicResultSchema),
});

export const sfxSearchSchema = musicSearchSchema;

export type MusicSearch = z.infer<typeof musicSearchSchema>;

type OpenverseCategory = 'music' | 'sound_effect';

// Treat the service's filters as hints: never surface more restrictive licences or mismatched categories.
function makeOpenverseHit(category: OpenverseCategory) {
  return z.object({
    title: z.string().trim().min(1),
    creator: z.string().nullish(),
    category: z.literal(category).nullish(),
    license: z.enum(['cc0', 'by']),
    license_version: z.string().nullish(),
    license_url: webUrl.nullish(),
    foreign_landing_url: webUrl,
    attribution: z.string().nullish(),
    duration: z.number().nonnegative().nullish(), // Openverse reports milliseconds.
  });
}

async function searchOpenverseAudio(
  query: string,
  category: OpenverseCategory,
  label: string,
  limit = 10,
  fetchFn = fetch,
): Promise<MusicSearch> {
  const q = query.trim();
  if (!q) throw new BayaanError(`Provide a ${label} search query.`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new BayaanError(`${label[0]!.toUpperCase()}${label.slice(1)} search limit must be an integer between 1 and 20.`);
  }
  const url = new URL('https://api.openverse.org/v1/audio/');
  url.search = new URLSearchParams({ q, category, license: 'cc0,by', page_size: String(limit) }).toString();
  const signal = AbortSignal.timeout(10_000);
  let body: unknown;
  try {
    const response = await fetchFn(url, { signal, redirect: 'error', credentials: 'omit' });
    if (!response.ok) throw new BayaanError(`Openverse ${label} search failed (HTTP ${response.status}).`);
    body = await response.json();
  } catch (error) {
    if (error instanceof BayaanError) throw error;
    throw new BayaanError(signal.aborted ? `Openverse ${label} search timed out.` : `Could not read Openverse ${label} results.`);
  }
  const payload = z.object({ results: z.array(z.unknown()) }).safeParse(body);
  if (!payload.success) throw new BayaanError(`Invalid Openverse ${label} search response.`);
  const hitSchema = makeOpenverseHit(category);
  const results: MusicSearch['results'] = [];
  for (const raw of payload.data.results) {
    const hit = hitSchema.safeParse(raw);
    if (!hit.success) continue;
    const item = hit.data;
    results.push({
      title: item.title,
      creator: item.creator ?? null,
      license: item.license === 'cc0' ? 'CC0' : 'CC-BY',
      licenseVersion: item.license_version ?? null,
      licenseUrl: item.license_url ?? null,
      landingUrl: item.foreign_landing_url,
      attribution: item.attribution ?? null,
      durationSeconds: item.duration == null ? null : item.duration / 1000,
    });
    if (results.length === limit) break;
  }
  return musicSearchSchema.parse({ ok: true, provider: 'openverse', query: q, results });
}

/** Explicit, anonymous metadata lookup only. Do not follow source, preview or audio URLs. */
export async function searchMusic(query: string, limit = 10, fetchFn = fetch): Promise<MusicSearch> {
  return searchOpenverseAudio(query, 'music', 'music', limit, fetchFn);
}

/** Explicit, anonymous metadata lookup for CC0/CC-BY sound effects & Foley on Openverse. */
export async function searchSfx(query: string, limit = 10, fetchFn = fetch): Promise<MusicSearch> {
  return searchOpenverseAudio(query, 'sound_effect', 'SFX', limit, fetchFn);
}

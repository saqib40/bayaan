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

export type MusicSearch = z.infer<typeof musicSearchSchema>;

// Treat the service's filters as hints: never surface more restrictive licences or non-music hits.
const openverseHit = z.object({
  title: z.string().trim().min(1),
  creator: z.string().nullish(),
  category: z.literal('music').optional(),
  license: z.enum(['cc0', 'by']),
  license_version: z.string().nullish(),
  license_url: webUrl.nullish(),
  foreign_landing_url: webUrl,
  attribution: z.string().nullish(),
  duration: z.number().nonnegative().nullish(), // Openverse reports milliseconds.
});

/** Explicit, anonymous metadata lookup only. Do not follow source, preview or audio URLs. */
export async function searchMusic(query: string, limit = 10, fetchFn = fetch): Promise<MusicSearch> {
  const q = query.trim();
  if (!q) throw new BayaanError('Provide a music search query.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new BayaanError('Music search limit must be an integer between 1 and 20.');
  }
  const url = new URL('https://api.openverse.org/v1/audio/');
  url.search = new URLSearchParams({ q, category: 'music', license: 'cc0,by', page_size: String(limit) }).toString();
  const signal = AbortSignal.timeout(10_000);
  let body: unknown;
  try {
    const response = await fetchFn(url, { signal, redirect: 'error', credentials: 'omit' });
    if (!response.ok) throw new BayaanError(`Openverse music search failed (HTTP ${response.status}).`);
    body = await response.json();
  } catch (error) {
    if (error instanceof BayaanError) throw error;
    throw new BayaanError(signal.aborted ? 'Openverse music search timed out.' : 'Could not read Openverse music results.');
  }
  const payload = z.object({ results: z.array(z.unknown()) }).safeParse(body);
  if (!payload.success) throw new BayaanError('Invalid Openverse music search response.');
  const results: MusicSearch['results'] = [];
  for (const raw of payload.data.results) {
    const hit = openverseHit.safeParse(raw);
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

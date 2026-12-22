import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { audioProfileSchema, profileAudio, suggestSections } from '../src/audio/profile.js';
import { musicSearchSchema, searchMusic } from '../src/audio/search.js';
import { resolveFfmpeg } from '../src/ffmpeg/resolve.js';

describe('audio section suggestions', () => {
  const curve = (...levels: number[]) => levels.map((rmsDb, i) => ({
    from: i * 10, to: (i + 1) * 10, rmsDb, peakDb: rmsDb + 3,
  }));

  it('merges ranges and distinguishes a local drop from the loudest passage', () => {
    expect(suggestSections(curve(-38, -38, -33, -30, -14, -27, -8))).toEqual([
      { label: 'intro', start: 0, end: 20, avgDb: -38 },
      { label: 'buildup', start: 20, end: 40, avgDb: -31.25 },
      { label: 'drop', start: 40, end: 50, avgDb: -14 },
      { label: 'breakdown', start: 50, end: 60, avgDb: -27 },
      { label: 'climax', start: 60, end: 70, avgDb: -8 },
    ]);
  });

  it('does not invent changes for empty, silent or steady audio', () => {
    expect(suggestSections([])).toEqual([]);
    expect(suggestSections(curve(-96, -96))).toEqual([]);
    expect(suggestSections(curve(-20, -20.1, -19.9))).toEqual([{ label: 'intro', start: 0, end: 30, avgDb: -20 }]);
  });
});

describe('local audio profile', () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), 'bayaan-profile-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  async function synthesize(name: string, source: string) {
    const file = path.join(dir, name);
    const ffmpeg = await resolveFfmpeg();
    await execa(ffmpeg.path, ['-v', 'error', '-f', 'lavfi', '-i', source, '-c:a', 'pcm_s16le', file]);
    return file;
  }

  it('measures 120 BPM, sample peak and duration-weighted RMS including a silent tail', async () => {
    // Ten seconds of 50 ms sine bursts every half-second, followed by one second of silence.
    const track = await synthesize('pulses 120.wav',
      'aevalsrc=0.8*sin(2*PI*440*t)*lt(mod(t\\,0.5)\\,0.05)*lt(t\\,10):s=22050:d=11');
    const result = await profileAudio(track);
    expect(result).toMatchObject({ ok: true, durationSeconds: 11, windowSeconds: 10 });
    expect(Math.abs(result.bpm! - 120)).toBeLessThan(2);
    expect(result.peakDb).toBeCloseTo(20 * Math.log10(0.8), 1);
    expect(result.rmsDb).toBeCloseTo(10 * Math.log10(0.8 ** 2 / 2 / 11), 1);
    expect(result.curve).toEqual([
      { from: 0, to: 10, rmsDb: -14.95, peakDb: -1.94 },
      { from: 10, to: 11, rmsDb: -96, peakDb: -96 },
    ]);
    expect(await profileAudio(track)).toEqual(result);
  });

  it('supports fractional windows and emits finite, JSON-safe silence levels', async () => {
    const track = await synthesize('silence.wav', 'aevalsrc=0:s=8000:d=1.25');
    const result = await profileAudio(track, 0.5);
    expect(result).toMatchObject({ bpm: null, peakDb: -96, rmsDb: -96, windowSeconds: 0.5, sections: [] });
    expect(result.curve.map(({ from, to }) => [from, to])).toEqual([[0, 0.5], [0.5, 1], [1, 1.25]]);
    expect(audioProfileSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });

  it('rejects invalid windows and nonlocal tracks before invoking ffmpeg', async () => {
    for (const seconds of [0, -1, NaN, Infinity]) {
      await expect(profileAudio('missing.wav', seconds)).rejects.toThrow(/window/i);
    }
    await expect(profileAudio('https://example.invalid/music.wav')).rejects.toThrow(/local audio file/i);
  });
});

describe('Openverse music metadata', () => {
  it('makes one anonymous, time-limited query and keeps only CC0 and CC-BY music metadata', async () => {
    const hit = {
      title: 'Dance', creator: 'Artist', category: 'music', duration: 42_500,
      foreign_landing_url: 'https://example.org/dance', url: 'https://example.org/dance.mp3',
    };
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [
      { ...hit, license: 'by-nc' },
      { ...hit, license: 'by-sa' },
      { ...hit, license: 'cc0', category: 'sound_effect' },
      { ...hit, license: 'by', license_version: '4.0', attribution: 'Dance by Artist',
        license_url: 'https://creativecommons.org/licenses/by/4.0/' },
      { ...hit, license: 'cc0', title: 'Sunrise' },
      { ...hit, license: 'cc0', title: 'Extra' },
    ] }));
    const result = await searchMusic('  bass & drums  ', 2, request);
    expect(request).toHaveBeenCalledTimes(1);
    const [input, options] = request.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://api.openverse.org/v1/audio/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'bass & drums', license: 'cc0,by', category: 'music', page_size: '2',
    });
    expect(options).toEqual({ signal: expect.any(AbortSignal), credentials: 'omit', redirect: 'error' });
    expect(musicSearchSchema.parse(result)).toMatchObject({
      ok: true, query: 'bass & drums', provider: 'openverse',
      results: [
        { title: 'Dance', creator: 'Artist', license: 'CC-BY', licenseVersion: '4.0',
          attribution: 'Dance by Artist', landingUrl: hit.foreign_landing_url, durationSeconds: 42.5 },
        { title: 'Sunrise', license: 'CC0' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('.mp3');
  });

  it('applies a ten-second timeout even when reading the metadata response', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const response = Response.json({ results: [] });
      vi.spyOn(response, 'json').mockImplementation(async () => {
        controller.abort();
        throw controller.signal.reason;
      });
      await expect(searchMusic('beat', 1, async () => response)).rejects.toThrow(/timed out/i);
      expect(timeout).toHaveBeenCalledWith(10_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('rejects bad input offline and reports service errors without dumping response bodies', async () => {
    const request = vi.fn<typeof fetch>();
    await expect(searchMusic(' ', 1, request)).rejects.toThrow(/query/i);
    await expect(searchMusic('beat', 1.5, request)).rejects.toThrow(/limit/i);
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(new Response('untrusted body', { status: 429 }));
    await expect(searchMusic('beat', 1, request)).rejects.toThrow('Openverse music search failed (HTTP 429).');
    request.mockResolvedValueOnce(Response.json({ results: null }));
    await expect(searchMusic('beat', 1, request)).rejects.toThrow(/invalid openverse/i);
  });
});

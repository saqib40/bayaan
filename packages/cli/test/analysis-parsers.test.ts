import { describe, expect, it } from 'vitest';
import {
  BayaanError,
  buildScenes,
  dominantColors,
  estimateBpm,
  parseEnvelope,
  parseMetadataPrint,
  parseProbeOutput,
  parseSceneCuts,
  pickOnsets,
  type EnvelopePoint,
} from '../src/index.js';

const PROBE_JSON = JSON.stringify({
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30000/1001', r_frame_rate: '30/1', duration: '12.512' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, channel_layout: 'stereo' },
    { index: 2, codec_type: 'audio', codec_name: 'opus', sample_rate: '44100', channels: 1 },
  ],
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '12.533333' },
});

describe('parseProbeOutput', () => {
  it('extracts duration, fps, resolution and every audio stream', () => {
    expect(parseProbeOutput(PROBE_JSON)).toEqual({
      duration: 12.533,
      fps: 29.97,
      width: 1080,
      height: 1920,
      videoCodec: 'h264',
      format: 'mov,mp4,m4a,3gp,3g2,mj2',
      audioStreams: [
        { index: 1, codec: 'aac', sampleRate: 48000, channels: 2, channelLayout: 'stereo' },
        { index: 2, codec: 'opus', sampleRate: 44100, channels: 1, channelLayout: null },
      ],
    });
  });

  it('falls back to r_frame_rate and the stream duration when avg rate and format duration are missing', () => {
    const json = JSON.stringify({
      streams: [{ index: 0, codec_type: 'video', width: 64, height: 64, avg_frame_rate: '0/0', r_frame_rate: '25/1', duration: '3.0' }],
    });

    expect(parseProbeOutput(json)).toMatchObject({ fps: 25, duration: 3, audioStreams: [] });
  });

  it('rejects input without a video stream', () => {
    const json = JSON.stringify({ streams: [{ index: 0, codec_type: 'audio' }], format: { duration: '1' } });

    expect(() => parseProbeOutput(json)).toThrow(BayaanError);
    expect(() => parseProbeOutput(json)).toThrow(/no video stream/);
  });
});

describe('parseMetadataPrint', () => {
  it('stores ffmpeg keys as plain data, including __proto__ and constructor', () => {
    const frames = parseMetadataPrint('frame:0 pts:0 pts_time:0\n__proto__=polluted\nconstructor=also-data');

    expect(frames).toHaveLength(1);
    expect(frames[0]?.values.__proto__).toBe('polluted');
    expect(frames[0]?.values.constructor).toBe('also-data');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('parseSceneCuts', () => {
  it('reads pts_time and lavfi.scene_score pairs from metadata=print output', () => {
    const stdout = [
      'frame:0    pts:15360   pts_time:1.2',
      'lavfi.scene_score=0.912345',
      'frame:1    pts:35840   pts_time:2.8',
      'lavfi.scene_score=1.000000',
      '',
    ].join('\n');

    expect(parseSceneCuts(stdout)).toEqual([
      { time: 1.2, score: 0.912 },
      { time: 2.8, score: 1 },
    ]);
  });

  it('accepts log-prefixed and showinfo lines (score unknown)', () => {
    const stderr = [
      '[Parsed_metadata_1 @ 0x6000] frame:0    pts:12800   pts_time:1',
      '[Parsed_metadata_1 @ 0x6000] lavfi.scene_score=0.5',
      '[Parsed_showinfo_2 @ 0x6100] n:   0 pts:  25600 pts_time:2       duration:512 fmt:yuv420p',
    ].join('\r\n');

    expect(parseSceneCuts(stderr)).toEqual([
      { time: 1, score: 0.5 },
      { time: 2, score: null },
    ]);
  });
});

describe('buildScenes', () => {
  it('splits [0, duration] at sorted, de-duplicated cuts inside the video', () => {
    const cuts = [
      { time: 2.8, score: 0.9 },
      { time: 0, score: 1 },
      { time: 1.2, score: 0.7 },
      { time: 1.2, score: 0.7 },
      { time: 4, score: 1 },
    ];

    expect(buildScenes(cuts, 4)).toEqual([
      { index: 0, start: 0, end: 1.2, duration: 1.2, cutScore: null },
      { index: 1, start: 1.2, end: 2.8, duration: 1.6, cutScore: 0.7 },
      { index: 2, start: 2.8, end: 4, duration: 1.2, cutScore: 0.9 },
    ]);
  });

  it('returns one scene spanning the whole video when there are no cuts', () => {
    expect(buildScenes([], 5.5)).toEqual([{ index: 0, start: 0, end: 5.5, duration: 5.5, cutScore: null }]);
  });
});

/** Envelope of 10 ms windows with a 50 ms burst at each onset time. */
function burstEnvelope(onsets: number[], length = 2, level = 0.5, noise = 0): EnvelopePoint[] {
  return Array.from({ length: Math.round(length / 0.01) }, (_, i) => {
    const time = i * 0.01;
    const inBurst = onsets.some((onset) => time >= onset - 1e-9 && time < onset + 0.05);
    return { time, level: inBurst ? level : noise * ((i % 3) / 3) };
  });
}

describe('parseEnvelope', () => {
  it('converts RMS dBFS to linear level at window centres, treating -inf as silence', () => {
    const stdout = [
      'frame:0    pts:0       pts_time:0',
      'lavfi.astats.Overall.RMS_level=-inf',
      'frame:1    pts:512     pts_time:0.02322',
      'lavfi.astats.Overall.RMS_level=-6.020600',
    ].join('\n');

    const envelope = parseEnvelope(stdout, 0.02);

    expect(envelope[0]).toEqual({ time: 0.01, level: 0 });
    expect(envelope[1]?.time).toBeCloseTo(0.03322, 6);
    expect(envelope[1]?.level).toBeCloseTo(0.5, 3);
  });
});

describe('pickOnsets', () => {
  it('finds one onset per burst at its start time', () => {
    const beats = pickOnsets(burstEnvelope([0.2, 0.7, 1.2, 1.7]));

    expect(beats.map((beat) => beat.time)).toEqual([0.2, 0.7, 1.2, 1.7]);
    expect(beats.every((beat) => beat.strength > 0 && beat.strength <= 1)).toBe(true);
  });

  it('keeps only the stronger of two onsets closer than minInterval', () => {
    const envelope = burstEnvelope([0.5]);
    // A weaker rise 40 ms after the main one.
    envelope[54] = { time: 0.54, level: 0.2 };
    envelope[55] = { time: 0.55, level: 0.45 };

    const beats = pickOnsets(envelope, { minInterval: 0.1 });

    expect(beats).toEqual([{ time: 0.5, strength: 1 }]);
  });

  it('reports a steady tone only where it starts, ignoring its low-level fluctuations', () => {
    const tone = burstEnvelope([], 2, 0.5, 0.01).map((p) => ({ ...p, level: p.time < 0.3 ? 0 : 0.5 + p.level }));

    expect(pickOnsets(tone).map((beat) => beat.time)).toEqual([0.3]);
  });

  it('returns no onsets for silence or an empty envelope', () => {
    expect(pickOnsets(burstEnvelope([]))).toEqual([]);
    expect(pickOnsets([])).toEqual([]);
  });
});

describe('estimateBpm', () => {
  it('derives tempo from jittery but regular onsets', () => {
    const beats = [0, 0.49, 1.01, 1.5, 2.0, 2.49, 3.01].map((time) => ({ time, strength: 1 }));

    expect(estimateBpm(beats)).toBeCloseTo(120, 0);
  });

  it('returns null with fewer than three onsets', () => {
    expect(estimateBpm([{ time: 0, strength: 1 }, { time: 0.5, strength: 1 }])).toBeNull();
  });
});

describe('dominantColors', () => {
  function pixels(...runs: [rgb: [number, number, number], count: number][]): Uint8Array {
    return Uint8Array.from(runs.flatMap(([rgb, count]) => Array.from({ length: count }, () => rgb).flat()));
  }

  it('orders colors by coverage and merges near-identical shades', () => {
    const colors = dominantColors(pixels([[250, 0, 0], 50], [[255, 5, 5], 10], [[0, 0, 255], 30], [[255, 255, 255], 10]));

    expect(colors.map((c) => c.hex)).toEqual(['#fb0101', '#0000ff', '#ffffff']);
    expect(colors.map((c) => c.weight)).toEqual([0.6, 0.3, 0.1]);
  });

  it('limits the number of colors and drops negligible ones', () => {
    const colors = dominantColors(pixels([[0, 0, 0], 995], [[255, 255, 255], 5]), 1);

    expect(colors).toEqual([{ hex: '#000000', weight: 0.995 }]);
  });
});

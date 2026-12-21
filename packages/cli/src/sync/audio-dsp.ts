import { readFile, rm } from 'node:fs/promises';
import { BayaanError } from '../errors.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Transcript } from '../stt/transcript.js';

export interface ProbedAudioStream {
  index: number;
  codec: string | null;
  channels: number | null;
}

/** Probes only audio streams so both video containers and audio-only `.wav`/`.mp3`/`.m4a` files work. */
export async function probeAudioStreams(tools: MediaTools, file: string): Promise<ProbedAudioStream[]> {
  const res = await tools.exec(tools.ffprobe, [
    '-v', 'error',
    '-select_streams', 'a',
    '-show_entries', 'stream=index,codec_name,channels',
    '-of', 'json',
    file,
  ]);
  if (res.exitCode !== 0) {
    throw new BayaanError(`Could not probe audio streams of "${file}": ${res.stderr.trim() || `exit ${res.exitCode}`}`);
  }
  const parsed = JSON.parse(res.stdout) as {
    streams?: { index: number; codec_name?: string; channels?: number }[];
  };
  return (parsed.streams ?? []).map((s) => ({
    index: s.index,
    codec: s.codec_name ?? null,
    channels: s.channels ?? null,
  }));
}

export const SYNC_SAMPLE_RATE = 4000;
export const ENVELOPE_RATE = 50; // 20 ms hop -> 0.02s lag resolution

export interface TrackMetrics {
  meanDb: number;
  maxDb: number;
  p50Db: number;
  p90Db: number;
  activeRatio: number;
  rmsEnvelope: Float64Array;
}

const toDb = (amp: number) => (amp <= 1e-6 ? -96 : roundSeconds(20 * Math.log10(amp), 1));

/** Extracts a mono s16le PCM track normalized to `[-1, 1]` via ffmpeg into a temp file and cleans up. */
export async function extractMonoPcm(
  tools: MediaTools,
  file: string,
  streamIndex: number,
  tempFile: string,
  sampleRate = SYNC_SAMPLE_RATE,
  maxSeconds?: number,
): Promise<Float32Array> {
  try {
    const args = [
      '-i', file,
      '-map', `0:${streamIndex}`,
      '-vn',
      ...(maxSeconds !== undefined && maxSeconds > 0 ? ['-t', String(maxSeconds)] : []),
      '-ac', '1',
      '-ar', String(sampleRate),
      '-f', 's16le',
      '-acodec', 'pcm_s16le',
      tempFile,
    ];
    await runFfmpeg(tools, args, `extracting PCM stream ${streamIndex}`);
    const buf = await readFile(tempFile);
    const count = Math.floor(buf.length / 2);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      out[i] = buf.readInt16LE(i * 2) / 32768;
    }
    return out;
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined);
  }
}

/** Computes dB distribution, active speaking ratio, and a 50 Hz RMS envelope from normalized PCM. */
export function computeTrackMetrics(pcm: Float32Array, sampleRate = SYNC_SAMPLE_RATE): TrackMetrics {
  const hop = Math.max(1, Math.round(sampleRate / ENVELOPE_RATE));
  const bins = Math.max(1, Math.floor(pcm.length / hop));
  const rmsEnvelope = new Float64Array(bins);
  const dbs: number[] = [];

  let sumSq = 0;
  let maxAmp = 0;
  let activeBins = 0;

  for (let b = 0; b < bins; b += 1) {
    let binSq = 0;
    const start = b * hop;
    const end = Math.min(pcm.length, start + hop);
    const len = Math.max(1, end - start);
    for (let i = start; i < end; i += 1) {
      const s = pcm[i] ?? 0;
      const abs = Math.abs(s);
      if (abs > maxAmp) maxAmp = abs;
      binSq += s * s;
    }
    sumSq += binSq;
    const rms = Math.sqrt(binSq / len);
    rmsEnvelope[b] = rms;
    const db = toDb(rms);
    dbs.push(db);
    if (db > -45) activeBins += 1;
  }

  dbs.sort((a, b) => a - b);
  const pickPct = (p: number) => dbs[Math.min(dbs.length - 1, Math.max(0, Math.floor(p * dbs.length)))] ?? -96;
  const globalRms = pcm.length > 0 ? Math.sqrt(sumSq / pcm.length) : 0;

  return {
    meanDb: toDb(globalRms),
    maxDb: toDb(maxAmp),
    p50Db: pickPct(0.5),
    p90Db: pickPct(0.9),
    activeRatio: roundSeconds(activeBins / bins, 3),
    rmsEnvelope,
  };
}

/** Pairwise Pearson correlation between two equal-rate series (overlapping prefix). */
export function pearsonCorrelation(a: Float64Array, b: Float64Array): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i += 1) {
    sumA += a[i] ?? 0;
    sumB += b[i] ?? 0;
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i += 1) {
    const da = (a[i] ?? 0) - meanA;
    const db = (b[i] ?? 0) - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  return denom <= 1e-12 ? 0 : roundSeconds(num / denom, 4);
}

/** In-place iterative Cooley-Tukey radix-2 FFT. Length must be a power of 2. */
function fftInPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wLenR = Math.cos(angle);
    const wLenI = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < half; k += 1) {
        const uR = re[i + k]!;
        const uI = im[i + k]!;
        const vR = re[i + k + half]! * wR - im[i + k + half]! * wI;
        const vI = re[i + k + half]! * wI + im[i + k + half]! * wR;
        re[i + k] = uR + vR;
        im[i + k] = uI + vI;
        re[i + k + half] = uR - vR;
        im[i + k + half] = uI - vI;
        const nextR = wR * wLenR - wI * wLenI;
        wI = wR * wLenI + wI * wLenR;
        wR = nextR;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] = re[i]! / n;
      im[i] = im[i]! / n;
    }
  }
}

export interface CrossCorrelationResult {
  /** Offset satisfying `master_time = local_time + offsetSeconds`. */
  offsetSeconds: number;
  peak: number;
  zScore: number;
}

/**
 * Pure-JS FFT cross-correlation between `master` and `target` envelopes.
 * Uses sign convention: `master_time = local_time + offsetSeconds`.
 */
export function fftCrossCorrelate(
  master: Float64Array,
  target: Float64Array,
  rateHz = ENVELOPE_RATE,
): CrossCorrelationResult {
  const minLen = master.length + target.length;
  let n = 1;
  while (n < minLen) n <<= 1;

  const meanM = master.reduce((s, v) => s + v, 0) / Math.max(1, master.length);
  const meanT = target.reduce((s, v) => s + v, 0) / Math.max(1, target.length);

  const mRe = new Float64Array(n);
  const mIm = new Float64Array(n);
  const tRe = new Float64Array(n);
  const tIm = new Float64Array(n);
  for (let i = 0; i < master.length; i += 1) mRe[i] = master[i]! - meanM;
  for (let i = 0; i < target.length; i += 1) tRe[i] = target[i]! - meanT;

  fftInPlace(mRe, mIm, false);
  fftInPlace(tRe, tIm, false);

  // Multiply FFT(master) * conj(FFT(target))
  const cRe = new Float64Array(n);
  const cIm = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    cRe[i] = mRe[i]! * tRe[i]! + mIm[i]! * tIm[i]!;
    cIm[i] = mIm[i]! * tRe[i]! - mRe[i]! * tIm[i]!;
  }
  fftInPlace(cRe, cIm, true);

  let bestIdx = 0;
  let bestVal = -Infinity;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const v = cRe[i]!;
    sum += v;
    sumSq += v * v;
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const signedLag = bestIdx > n / 2 ? bestIdx - n : bestIdx;
  return {
    offsetSeconds: roundSeconds(signedLag / rateHz, 3),
    peak: roundSeconds(bestVal, 4),
    zScore: std <= 1e-12 ? 0 : roundSeconds((bestVal - mean) / std, 2),
  };
}

export interface PhraseAnchorResult {
  offsetSeconds: number;
  inliers: number;
  totalMatches: number;
}

function tokenizeSegments(transcript: Transcript): { word: string; time: number }[] {
  const tokens: { word: string; time: number }[] = [];
  for (const seg of transcript.segments) {
    if (seg.words.length > 0) {
      for (const w of seg.words) {
        const clean = w.word.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (clean) tokens.push({ word: clean, time: w.start + transcript.offsetS });
      }
      continue;
    }
    const rawWords = seg.text
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z0-9]/g, ''))
      .filter(Boolean);
    const dur = Math.max(0.05, seg.end - seg.start);
    rawWords.forEach((word, idx) => {
      tokens.push({ word, time: seg.start + transcript.offsetS + (idx / Math.max(1, rawWords.length)) * dur });
    });
  }
  return tokens;
}

/**
 * Computes transcript phrase-anchor offset (`master_time = target_time + offsetSeconds`) from
 * matching 3-word n-grams across canonical transcripts.
 */
export function matchPhraseAnchors(
  master: Transcript,
  target: Transcript,
  inlierToleranceS = 0.5,
): PhraseAnchorResult | null {
  const mTokens = tokenizeSegments(master);
  const tTokens = tokenizeSegments(target);
  if (mTokens.length < 3 || tTokens.length < 3) return null;

  const index = new Map<string, number[]>();
  for (let i = 0; i <= mTokens.length - 3; i += 1) {
    const key = `${mTokens[i]!.word} ${mTokens[i + 1]!.word} ${mTokens[i + 2]!.word}`;
    const list = index.get(key) ?? [];
    list.push(mTokens[i]!.time);
    index.set(key, list);
  }

  const deltas: number[] = [];
  for (let i = 0; i <= tTokens.length - 3; i += 1) {
    const key = `${tTokens[i]!.word} ${tTokens[i + 1]!.word} ${tTokens[i + 2]!.word}`;
    const hits = index.get(key);
    if (!hits || hits.length > 3) continue; // skip very repetitive boilerplate phrases
    for (const mTime of hits) {
      deltas.push(mTime - tTokens[i]!.time);
    }
  }
  if (deltas.length === 0) return null;

  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)]!;
  const inliers = deltas.filter((d) => Math.abs(d - median) <= inlierToleranceS);
  const refined = inliers.reduce((s, d) => s + d, 0) / Math.max(1, inliers.length);
  return {
    offsetSeconds: roundSeconds(refined, 3),
    inliers: inliers.length,
    totalMatches: deltas.length,
  };
}

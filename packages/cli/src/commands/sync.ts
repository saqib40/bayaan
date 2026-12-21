import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import type { MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { transcriptSchema, type Transcript } from '../stt/transcript.js';
import {
  computeTrackMetrics,
  ENVELOPE_RATE,
  extractMonoPcm,
  fftCrossCorrelate,
  matchPhraseAnchors,
  probeAudioStreams,
} from '../sync/audio-dsp.js';
import { displayPath, slugify, workspaceRoot } from '../workspace.js';

export const syncEntrySchema = z.object({
  file: z.string(),
  streamIndex: z.number().int(),
  /** Offset satisfying `master_time = local_time + offsetSeconds`. */
  offsetSeconds: z.number(),
  envelopeOffsetSeconds: z.number(),
  zScore: z.number(),
  method: z.enum(['envelope-fft', 'phrase-anchor']),
  anchorInliers: z.number().int().nullable(),
  falsePeakRescued: z.boolean(),
  driftSeconds: z.number().nullable(),
  warnings: z.array(z.string()),
});

export const syncResultSchema = z.object({
  ok: z.literal(true),
  convention: z.literal('master_time = local_time + offsetSeconds'),
  master: z.string(),
  outFile: z.string(),
  offsets: z.array(syncEntrySchema),
});

export type SyncEntry = z.infer<typeof syncEntrySchema>;
export type SyncResult = z.infer<typeof syncResultSchema>;

export interface SyncOptions {
  master: string;
  transcripts?: string;
  out?: string;
}

export interface SyncDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

function loadTranscriptFor(dir: string, videoPath: string): Promise<Transcript | null> {
  const stem = slugify(path.basename(videoPath, path.extname(videoPath)));
  const candidates = [
    path.join(dir, `${stem}.json`),
    path.join(dir, `${path.basename(videoPath, path.extname(videoPath))}.json`),
  ];
  return (async () => {
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      try {
        const parsed = transcriptSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (parsed.success) return parsed.data;
      } catch {
        // ignore invalid transcript
      }
    }
    return null;
  })();
}

/**
 * Aligns one or more target media files onto `--master` using FFT envelope cross-correlation,
 * multi-window drift checks, and optional transcript phrase-anchor refinement.
 */
export async function syncFootage(
  targets: readonly string[],
  options: SyncOptions,
  overrides: Partial<SyncDeps> = {},
): Promise<SyncResult> {
  if (targets.length === 0) throw new BayaanError('Provide at least one target media file to sync.');
  const deps: SyncDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const masterPath = path.resolve(deps.cwd, options.master);
  if (!existsSync(masterPath)) throw new BayaanError(`Master media file not found: ${options.master}`);

  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const outFile = options.out ? path.resolve(deps.cwd, options.out) : path.join(workspaceRoot(deps.cwd), 'sync', 'offsets.json');
  await mkdir(path.dirname(outFile), { recursive: true });
  const tempDir = path.join(workspaceRoot(deps.cwd), `.sync-tmp-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  try {
    const masterStreams = await probeAudioStreams(tools, masterPath);
    const masterStream = masterStreams[0]?.index;
    if (masterStream === undefined) throw new BayaanError(`Master file "${options.master}" has no audio stream.`);
    const masterPcm = await extractMonoPcm(tools, masterPath, masterStream, path.join(tempDir, 'master.pcm'));
    const masterEnv = computeTrackMetrics(masterPcm).rmsEnvelope;

    const transcriptsDir = options.transcripts ? path.resolve(deps.cwd, options.transcripts) : null;
    const masterTranscript = transcriptsDir ? await loadTranscriptFor(transcriptsDir, masterPath) : null;

    const offsets: SyncEntry[] = [];
    for (const [idx, rawTarget] of targets.entries()) {
      const targetPath = path.resolve(deps.cwd, rawTarget);
      if (!existsSync(targetPath)) throw new BayaanError(`Target media file not found: ${rawTarget}`);
      const targetStreams = await probeAudioStreams(tools, targetPath);
      const targetStream = targetStreams[0]?.index;
      if (targetStream === undefined) throw new BayaanError(`Target file "${rawTarget}" has no audio stream.`);

      const targetPcm = await extractMonoPcm(tools, targetPath, targetStream, path.join(tempDir, `t-${idx}.pcm`));
      const targetEnv = computeTrackMetrics(targetPcm).rmsEnvelope;
      const fft = fftCrossCorrelate(masterEnv, targetEnv, ENVELOPE_RATE);

      const warnings: string[] = [];
      let finalOffset = fft.offsetSeconds;
      let method: SyncEntry['method'] = 'envelope-fft';
      let anchorInliers: number | null = null;
      let falsePeakRescued = false;

      if (fft.zScore < 4) {
        warnings.push(`Weak envelope correlation peak (z=${fft.zScore}) — verify manually or pass --transcripts.`);
      }

      // Multi-window drift check across first and second half when overlap is >= 20s
      let driftSeconds: number | null = null;
      if (masterEnv.length >= 20 * ENVELOPE_RATE && targetEnv.length >= 20 * ENVELOPE_RATE) {
        const halfM = Math.floor(masterEnv.length / 2);
        const halfT = Math.floor(targetEnv.length / 2);
        const firstHalf = fftCrossCorrelate(masterEnv.subarray(0, halfM), targetEnv.subarray(0, halfT), ENVELOPE_RATE);
        const secondHalf = fftCrossCorrelate(masterEnv.subarray(halfM), targetEnv.subarray(halfT), ENVELOPE_RATE);
        const secondOffset = secondHalf.offsetSeconds + (halfM - halfT) / ENVELOPE_RATE;
        driftSeconds = roundSeconds(Math.abs(secondOffset - firstHalf.offsetSeconds), 3);
        if (driftSeconds > 0.15) {
          warnings.push(`Potential clock drift detected (${driftSeconds}s between first and second half).`);
        }
      }

      if (masterTranscript && transcriptsDir) {
        const targetTranscript = await loadTranscriptFor(transcriptsDir, targetPath);
        if (targetTranscript) {
          const anchor = matchPhraseAnchors(masterTranscript, targetTranscript);
          if (anchor && anchor.inliers >= 2) {
            anchorInliers = anchor.inliers;
            if (Math.abs(anchor.offsetSeconds - fft.offsetSeconds) > 1.0) {
              falsePeakRescued = true;
              warnings.push(
                `Phrase anchors (${anchor.inliers} inliers) disagreed with envelope FFT (${fft.offsetSeconds}s → ${anchor.offsetSeconds}s); using anchor offset.`,
              );
            }
            finalOffset = anchor.offsetSeconds;
            method = 'phrase-anchor';
          }
        }
      }

      offsets.push(
        syncEntrySchema.parse({
          file: displayPath(targetPath, deps.cwd),
          streamIndex: targetStream,
          offsetSeconds: finalOffset,
          envelopeOffsetSeconds: fft.offsetSeconds,
          zScore: fft.zScore,
          method,
          anchorInliers,
          falsePeakRescued,
          driftSeconds,
          warnings,
        }),
      );
    }

    const result = syncResultSchema.parse({
      ok: true,
      convention: 'master_time = local_time + offsetSeconds',
      master: displayPath(masterPath, deps.cwd),
      outFile: displayPath(outFile, deps.cwd),
      offsets,
    });
    await writeFile(outFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return result;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runSync(
  targets: readonly string[],
  options: SyncOptions,
  output: Output,
  overrides: Partial<SyncDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await syncFootage(targets, options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  output.info(`Synced ${result.offsets.length} file(s) to master ${result.master} (${result.convention}) → ${result.outFile}`);
  for (const entry of result.offsets) {
    output.info(
      `  ${entry.file}: offset ${entry.offsetSeconds >= 0 ? '+' : ''}${entry.offsetSeconds}s ` +
        `(${entry.method}, z=${entry.zScore}${entry.anchorInliers !== null ? `, inliers=${entry.anchorInliers}` : ''})`,
    );
    for (const warning of entry.warnings) output.info(`    warn: ${warning}`);
  }
  return ExitCode.Ok;
}

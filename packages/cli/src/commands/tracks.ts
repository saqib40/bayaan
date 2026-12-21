import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import type { MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { computeTrackMetrics, extractMonoPcm, pearsonCorrelation, probeAudioStreams } from '../sync/audio-dsp.js';
import { displayPath, workspaceRoot } from '../workspace.js';

export const trackProfileSchema = z.object({
  id: z.string(),
  file: z.string(),
  streamIndex: z.number().int(),
  channels: z.number().int().nullable(),
  codec: z.string().nullable(),
  meanDb: z.number(),
  maxDb: z.number(),
  p50Db: z.number(),
  p90Db: z.number(),
  activeRatio: z.number(),
  label: z.enum(['silent', 'duplicate', 'distinct']),
  duplicateOf: z.string().nullable(),
});

export const tracksResultSchema = z.object({
  ok: z.literal(true),
  tracks: z.array(trackProfileSchema),
  correlations: z.array(z.object({ a: z.string(), b: z.string(), correlation: z.number() })),
});

export type TrackProfile = z.infer<typeof trackProfileSchema>;
export type TracksResult = z.infer<typeof tracksResultSchema>;

export interface TracksDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

/** Profiles every audio stream across one or more media files as `silent`, `duplicate`, or `distinct`. */
export async function profileTracks(files: readonly string[], overrides: Partial<TracksDeps> = {}): Promise<TracksResult> {
  if (files.length === 0) throw new BayaanError('Provide at least one media file.');
  const deps: TracksDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const tempDir = path.join(workspaceRoot(deps.cwd), `.tracks-tmp-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  try {
    const rawTracks: {
      id: string;
      file: string;
      streamIndex: number;
      channels: number | null;
      codec: string | null;
      metrics: ReturnType<typeof computeTrackMetrics>;
    }[] = [];

    for (const rawFile of files) {
      const fullPath = path.resolve(deps.cwd, rawFile);
      if (!existsSync(fullPath)) throw new BayaanError(`Media file not found: ${rawFile}`);
      const rel = displayPath(fullPath, deps.cwd);
      const audioStreams = await probeAudioStreams(tools, fullPath);
      for (const stream of audioStreams) {
        const tempFile = path.join(tempDir, `${rawTracks.length}-s${stream.index}.pcm`);
        const pcm = await extractMonoPcm(tools, fullPath, stream.index, tempFile);
        rawTracks.push({
          id: `${rel}#${stream.index}`,
          file: rel,
          streamIndex: stream.index,
          channels: stream.channels,
          codec: stream.codec,
          metrics: computeTrackMetrics(pcm),
        });
      }
    }

    const correlations: TracksResult['correlations'] = [];
    const duplicateOf = new Map<string, string>();
    for (let i = 0; i < rawTracks.length; i += 1) {
      const a = rawTracks[i]!;
      if (a.metrics.maxDb <= -60 || a.metrics.meanDb <= -65) continue;
      for (let j = i + 1; j < rawTracks.length; j += 1) {
        const b = rawTracks[j]!;
        if (b.metrics.maxDb <= -60 || b.metrics.meanDb <= -65) continue;
        const correlation = pearsonCorrelation(a.metrics.rmsEnvelope, b.metrics.rmsEnvelope);
        correlations.push({ a: a.id, b: b.id, correlation });
        if (correlation >= 0.99 && !duplicateOf.has(b.id)) {
          duplicateOf.set(b.id, a.id);
        }
      }
    }

    const tracks: TrackProfile[] = rawTracks.map((t) => {
      const silent = t.metrics.maxDb <= -60 || t.metrics.meanDb <= -65;
      const dup = duplicateOf.get(t.id) ?? null;
      return trackProfileSchema.parse({
        id: t.id,
        file: t.file,
        streamIndex: t.streamIndex,
        channels: t.channels,
        codec: t.codec,
        meanDb: t.metrics.meanDb,
        maxDb: t.metrics.maxDb,
        p50Db: t.metrics.p50Db,
        p90Db: t.metrics.p90Db,
        activeRatio: t.metrics.activeRatio,
        label: silent ? 'silent' : dup ? 'duplicate' : 'distinct',
        duplicateOf: dup,
      });
    });

    return tracksResultSchema.parse({ ok: true, tracks, correlations });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runTracks(
  files: readonly string[],
  output: Output,
  overrides: Partial<TracksDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await profileTracks(files, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  for (const track of result.tracks) {
    const dupNote = track.duplicateOf ? ` (dup of ${track.duplicateOf})` : '';
    output.info(
      `  [${track.label.padEnd(9)}] ${track.id} · mean ${track.meanDb} dB · max ${track.maxDb} dB · ` +
        `p90 ${track.p90Db} dB · active ${(track.activeRatio * 100).toFixed(0)}%${dupNote}`,
    );
  }
  return ExitCode.Ok;
}

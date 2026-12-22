import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { masterAudio, measurementSchema } from '../audio/master.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { parseCompositions, selectComposition } from '../render/range.js';
import { compositionsArgs, resolveRemotionCli, type RemotionCliLookup } from '../render/remotion.js';
import { assertCompositionMatchesVideo, probeExactVideo } from '../render/splice.js';
import { displayPath } from '../workspace.js';
import { parseZoomNumber } from '../zoom/range.js';
import { DEFAULT_ENTRY } from './render-range.js';

export interface RemuxAudioOptions {
  video: string;
  out: string;
  audio?: string;
  project?: string;
  entry?: string;
  composition?: string;
  loudnorm?: string;
  truePeak?: string;
}

export interface RemuxAudioDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  remotion: Partial<RemotionCliLookup>;
}

export const remuxAudioResultSchema = z.object({
  ok: z.literal(true),
  video: z.string(),
  out: z.string(),
  audioSource: z.enum(['file', 'remotion']),
  duration: z.number(),
  frameCount: z.number().int(),
  inputFrameCount: z.number().int(),
  frameCountMatch: z.boolean(),
  loudnorm: z.number().nullable(),
  truePeakDbfs: z.number().nullable(),
  measured: measurementSchema.optional(),
  elapsedMs: z.number(),
  warnings: z.array(z.string()),
});

export type RemuxAudioResult = z.infer<typeof remuxAudioResultSchema>;

/** Losslessly copies the video bitstream while replacing its audio track (from Remotion or `--audio`). */
export async function remuxAudio(
  options: RemuxAudioOptions,
  overrides: Partial<RemuxAudioDeps> = {},
): Promise<RemuxAudioResult> {
  const started = Date.now();
  const deps: RemuxAudioDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, remotion: {}, ...overrides };
  const videoPath = path.resolve(deps.cwd, options.video);
  const outPath = path.resolve(deps.cwd, options.out);
  if (!existsSync(videoPath)) throw new BayaanError(`Input video not found: ${options.video}`);

  const loudnorm = options.loudnorm !== undefined ? parseZoomNumber('loudnorm', options.loudnorm) : null;
  const truePeakDbfs = options.truePeak !== undefined ? parseZoomNumber('true-peak', options.truePeak) : loudnorm !== null ? -1.0 : null;

  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const inputInfo = await probeExactVideo(tools, videoPath);
  const warnings: string[] = [];

  await mkdir(path.dirname(outPath), { recursive: true });
  const tempDir = path.join(path.dirname(outPath), `.bayaan-remux-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  try {
    let audioPath: string;
    let audioSource: 'file' | 'remotion';
    if (options.audio !== undefined) {
      audioPath = path.resolve(deps.cwd, options.audio);
      if (!existsSync(audioPath)) throw new BayaanError(`Audio file not found: ${options.audio}`);
      audioSource = 'file';
    } else {
      const projectDir = path.resolve(deps.cwd, options.project ?? '.');
      const entry = options.entry ?? DEFAULT_ENTRY;
      const cli = resolveRemotionCli(projectDir, deps.remotion);
      const compRes = await deps.exec(cli.command, [...cli.args, ...compositionsArgs(entry)], { cwd: projectDir });
      if (compRes.exitCode !== 0) {
        throw new BayaanError(`remotion compositions failed: ${compRes.stderr.trim() || compRes.stdout.trim()}`);
      }
      const composition = selectComposition(parseCompositions(compRes.stdout), options.composition);
      warnings.push(...assertCompositionMatchesVideo(composition, inputInfo, options.video));

      audioPath = path.join(tempDir, 'audio.wav');
      const renderRes = await deps.exec(
        cli.command,
        [...cli.args, 'render', entry, composition.id, audioPath, '--codec=wav', '--overwrite', '--log=error'],
        { cwd: projectDir },
      );
      if (renderRes.exitCode !== 0) {
        throw new BayaanError(`remotion audio render failed: ${renderRes.stderr.trim() || renderRes.stdout.trim()}`);
      }
      audioSource = 'remotion';
    }

    const tempOut = path.join(tempDir, 'output.mp4');
    const ffmpegArgs = [
      '-i', videoPath,
      '-i', audioPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
    ];
    let measured;
    if (loudnorm !== null) {
      measured = await masterAudio(tools, ffmpegArgs, tempOut, 1,
        { targetLufs: loudnorm, truePeakDb: truePeakDbfs ?? -1 }, warnings,
        Math.round(inputInfo.frameCount / inputInfo.fps * 48000));
    } else {
      await runFfmpeg(tools, [...ffmpegArgs, '-shortest', tempOut], 'remuxing audio onto video');
    }

    const outInfo = await probeExactVideo(tools, tempOut);
    const frameCountMatch = outInfo.frameCount === inputInfo.frameCount;
    if (!frameCountMatch) {
      warnings.push(`Output frame count (${outInfo.frameCount}) differs from input (${inputInfo.frameCount}).`);
    }
    await rename(tempOut, outPath);

    return remuxAudioResultSchema.parse({
      ok: true,
      video: displayPath(videoPath, deps.cwd),
      out: displayPath(outPath, deps.cwd),
      audioSource,
      duration: outInfo.duration,
      frameCount: outInfo.frameCount,
      inputFrameCount: inputInfo.frameCount,
      frameCountMatch,
      loudnorm,
      truePeakDbfs,
      measured,
      elapsedMs: Date.now() - started,
      warnings,
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runRemuxAudio(
  options: RemuxAudioOptions,
  output: Output,
  overrides: Partial<RemuxAudioDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await remuxAudio(options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  output.info(
    `Remuxed audio (${result.audioSource}) → ${result.out} ` +
      `(${result.frameCount} frames · ${result.duration}s · ${(result.elapsedMs / 1000).toFixed(1)}s)`,
  );
  if (result.measured) {
    output.info(`  measured ${result.measured.integratedLufs} LUFS · ${result.measured.truePeakDbfs} dBTP (${result.measured.passes} passes)`);
  }
  for (const warning of result.warnings) output.info(`  warn   ${warning}`);
  return ExitCode.Ok;
}

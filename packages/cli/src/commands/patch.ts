import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { parseCompositions, selectComposition } from '../render/range.js';
import { compositionsArgs, resolveRemotionCli, type RemotionCliLookup } from '../render/remotion.js';
import {
  assertCompositionMatchesVideo,
  buildPatchFilterComplex,
  parseFrameRange,
  pickVideoEncoderArgs,
  probeExactVideo,
} from '../render/splice.js';
import { displayPath } from '../workspace.js';
import { DEFAULT_ENTRY } from './render-range.js';

export interface PatchOptions {
  video: string;
  frames: string;
  out: string;
  keepAudio?: boolean;
  patchVideo?: string;
  project?: string;
  entry?: string;
  composition?: string;
}

export interface PatchDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  remotion: Partial<RemotionCliLookup>;
}

export const patchResultSchema = z.object({
  ok: z.literal(true),
  video: z.string(),
  out: z.string(),
  frames: z.object({ start: z.number().int(), end: z.number().int(), count: z.number().int() }),
  keepAudio: z.boolean(),
  duration: z.number(),
  frameCount: z.number().int(),
  inputFrameCount: z.number().int(),
  frameCountMatch: z.boolean(),
  elapsedMs: z.number(),
  warnings: z.array(z.string()),
});

export type PatchResult = z.infer<typeof patchResultSchema>;

/** Frame-accurately patches `[START-END]` of an existing rendered video using Remotion or `--patch-video`. */
export async function patchVideo(options: PatchOptions, overrides: Partial<PatchDeps> = {}): Promise<PatchResult> {
  const started = Date.now();
  const deps: PatchDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, remotion: {}, ...overrides };
  const videoPath = path.resolve(deps.cwd, options.video);
  const outPath = path.resolve(deps.cwd, options.out);
  if (!existsSync(videoPath)) throw new BayaanError(`Input video not found: ${options.video}`);
  const range = parseFrameRange(options.frames);

  const resolveDeps: Partial<ResolveDeps> = { exec: deps.exec, ...deps.resolve };
  const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
  const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec: deps.exec };

  const inputInfo = await probeExactVideo(tools, videoPath);
  if (range.end >= inputInfo.frameCount) {
    throw new BayaanError(
      `--frames end (${range.end}) is out of bounds for ${options.video} (${inputInfo.frameCount} frames, max index ${inputInfo.frameCount - 1}).`,
    );
  }

  const keepAudio = options.keepAudio === true;
  const warnings: string[] = [];

  await mkdir(path.dirname(outPath), { recursive: true });
  const tempDir = path.join(path.dirname(outPath), `.bayaan-patch-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  try {
    let patchPath: string;
    let audioPath: string | null = null;

    if (options.patchVideo !== undefined) {
      patchPath = path.resolve(deps.cwd, options.patchVideo);
      if (!existsSync(patchPath)) throw new BayaanError(`Patch video not found: ${options.patchVideo}`);
      const patchInfo = await probeExactVideo(tools, patchPath);
      const expectedPatchFrames = range.end - range.start + 1;
      if (patchInfo.width !== inputInfo.width || patchInfo.height !== inputInfo.height) {
        throw new BayaanError(
          `Patch resolution (${patchInfo.width}x${patchInfo.height}) does not match input (${inputInfo.width}x${inputInfo.height}).`,
        );
      }
      if (patchInfo.frameCount !== expectedPatchFrames) {
        warnings.push(`Patch clip has ${patchInfo.frameCount} frames; expected ${expectedPatchFrames} for ${range.start}-${range.end}.`);
      }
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

      patchPath = path.join(tempDir, 'patch.mp4');
      const patchRender = await deps.exec(
        cli.command,
        [
          ...cli.args,
          'render',
          entry,
          composition.id,
          patchPath,
          `--frames=${range.start}-${range.end}`,
          '--muted',
          '--overwrite',
          '--log=error',
        ],
        { cwd: projectDir },
      );
      if (patchRender.exitCode !== 0) {
        throw new BayaanError(`remotion patch render failed: ${patchRender.stderr.trim() || patchRender.stdout.trim()}`);
      }

      if (!keepAudio) {
        audioPath = path.join(tempDir, 'audio.wav');
        const audioRender = await deps.exec(
          cli.command,
          [...cli.args, 'render', entry, composition.id, audioPath, '--codec=wav', '--overwrite', '--log=error'],
          { cwd: projectDir },
        );
        if (audioRender.exitCode !== 0) {
          throw new BayaanError(`remotion audio render failed: ${audioRender.stderr.trim() || audioRender.stdout.trim()}`);
        }
      }
    }

    const filterComplex = buildPatchFilterComplex(range.start, range.end, inputInfo.frameCount);
    const encoderArgs = await pickVideoEncoderArgs(tools);
    const tempOut = path.join(tempDir, 'output.mp4');
    const args = ['-i', videoPath, '-i', patchPath];
    if (audioPath) args.push('-i', audioPath);
    args.push('-filter_complex', filterComplex, '-map', '[v]');

    if (audioPath) {
      args.push('-map', '2:a:0', '-c:a', 'aac', '-b:a', '192k');
    } else if (keepAudio && inputInfo.hasAudio) {
      args.push('-map', '0:a:0', '-c:a', 'copy');
    }
    args.push(...encoderArgs, '-r', String(inputInfo.fps), '-movflags', '+faststart', tempOut);

    await runFfmpeg(tools, args, 'splicing patched frame range');
    await rename(tempOut, outPath);

    const outInfo = await probeExactVideo(tools, outPath);
    const frameCountMatch = outInfo.frameCount === inputInfo.frameCount;
    if (!frameCountMatch) {
      warnings.push(`Output frame count (${outInfo.frameCount}) differs from input (${inputInfo.frameCount}).`);
    }

    return patchResultSchema.parse({
      ok: true,
      video: displayPath(videoPath, deps.cwd),
      out: displayPath(outPath, deps.cwd),
      frames: { start: range.start, end: range.end, count: range.end - range.start + 1 },
      keepAudio,
      duration: outInfo.duration,
      frameCount: outInfo.frameCount,
      inputFrameCount: inputInfo.frameCount,
      frameCountMatch,
      elapsedMs: Date.now() - started,
      warnings,
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runPatch(
  options: PatchOptions,
  output: Output,
  overrides: Partial<PatchDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const result = await patchVideo(options, {
    ...overrides,
    exec: (file, args, opts) => baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  output.info(
    `Patched frames ${result.frames.start}-${result.frames.end} (${result.frames.count}f) → ${result.out} ` +
      `(${result.frameCount} total frames · ${result.duration}s · ${(result.elapsedMs / 1000).toFixed(1)}s)`,
  );
  for (const warning of result.warnings) output.info(`  warn   ${warning}`);
  return ExitCode.Ok;
}

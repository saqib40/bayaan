import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resolveBrowserExecutable } from '../engines/browser.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn, type ExecResult } from '../ffmpeg/run.js';
import type { Output } from '../output.js';
import { parseCompositions, selectComposition, type CompositionInfo } from '../render/range.js';
import { compositionsArgs, resolveRemotionCli, type RemotionCli, type RemotionCliLookup } from '../render/remotion.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';
import { parseZoomNumber } from '../zoom/range.js';
import { DEFAULT_ENTRY } from './render-range.js';

export type OverlayCodec = 'prores' | 'vp9';

export interface RenderOverlayOptions {
  out: string;
  codec?: string;
  composition?: string;
  from?: string;
  to?: string;
  entry?: string;
  project?: string;
  browserExecutable?: string;
}

export interface RenderOverlayDeps {
  cwd: string;
  exec: ExecFn;
  remotion: Partial<RemotionCliLookup>;
  resolve: Partial<ResolveDeps>;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

export const renderOverlayResultSchema = z.object({
  ok: z.literal(true),
  project: z.string(),
  composition: z.string(),
  out: z.string(),
  codec: z.enum(['prores', 'vp9']),
  pixelFormat: z.string(),
  hasAlpha: z.boolean(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  frames: z.object({ start: z.number().int(), end: z.number().int(), count: z.number().int() }),
  browserExecutable: z.string().nullable().optional(),
  warnings: z.array(z.string()),
});

export type RenderOverlayResult = z.infer<typeof renderOverlayResultSchema>;

export interface OverlayRenderArgsOptions {
  entry: string;
  compositionId: string;
  outPath: string;
  codec: OverlayCodec;
  frames?: { start: number; end: number };
  browserExecutable?: string;
  verbose: boolean;
}

/** Builds deterministic Remotion CLI arguments for rendering an alpha-channel overlay video. */
export function overlayRenderArgs(options: OverlayRenderArgsOptions): string[] {
  const codecArgs =
    options.codec === 'prores'
      ? ['--codec=prores', '--prores-profile=4444', '--pixel-format=yuva444p10le', '--image-format=png']
      : ['--codec=vp9', '--pixel-format=yuva420p', '--image-format=png'];
  return [
    'render',
    options.entry,
    options.compositionId,
    options.outPath,
    ...codecArgs,
    ...(options.frames ? [`--frames=${options.frames.start}-${options.frames.end}`] : []),
    ...(options.browserExecutable ? [`--browser-executable=${options.browserExecutable}`] : []),
    '--muted',
    '--overwrite',
    `--log=${options.verbose ? 'verbose' : 'error'}`,
  ];
}

function parseOverlayCodec(raw: string | undefined, outArg: string): OverlayCodec {
  const ext = path.extname(outArg).toLowerCase();
  const normalized = (raw ?? (ext === '.webm' ? 'vp9' : 'prores')).toLowerCase();
  if (normalized !== 'prores' && normalized !== 'vp9') {
    throw new BayaanError(`--codec must be "prores" or "vp9" (got "${raw}").`);
  }
  const expectedExt = normalized === 'prores' ? '.mov' : '.webm';
  if (ext !== expectedExt) {
    throw new BayaanError(
      `Codec "${normalized}" requires an output path ending in "${expectedExt}" (got "${outArg}"; use ".mov" for prores or ".webm" for vp9).`,
    );
  }
  return normalized;
}

function hasAlphaPixFmt(pixFmt: string | null): boolean {
  if (!pixFmt) return false;
  return /^(?:yuva|rgba|argb|bgra|abgr|gbrap|ya)/i.test(pixFmt);
}

function tail(text: string, lines = 12): string {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

function remotionFailure(what: string, result: ExecResult): BayaanError {
  return new BayaanError(`remotion ${what} failed (exit ${result.exitCode}):\n${tail(`${result.stdout}\n${result.stderr}`)}`);
}

async function listCompositions(
  cli: RemotionCli,
  exec: ExecFn,
  projectDir: string,
  entry: string,
  browserExecutable?: string,
): Promise<CompositionInfo[]> {
  const args = [
    ...cli.args,
    ...compositionsArgs(entry),
    ...(browserExecutable ? [`--browser-executable=${browserExecutable}`] : []),
  ];
  const result = await exec(cli.command, args, { cwd: projectDir });
  if (result.exitCode !== 0) throw remotionFailure('compositions', result);
  const compositions = parseCompositions(result.stdout);
  if (compositions.length === 0) {
    throw new BayaanError(`Could not read any composition from \`remotion compositions\` output:\n${tail(result.stdout)}`);
  }
  return compositions;
}

async function probeOverlayAlpha(
  ffprobePath: string,
  exec: ExecFn,
  filePath: string,
  codec: OverlayCodec,
): Promise<{ pixelFormat: string | null; hasAlpha: boolean }> {
  const parseOutput = (stdout: string): { pixelFormat: string | null; hasAlpha: boolean } | null => {
    if (!stdout.trim()) return null;
    try {
      const parsed = JSON.parse(stdout) as { streams?: Array<{ pix_fmt?: string; tags?: { alpha_mode?: string } }> };
      const stream = parsed.streams?.[0];
      if (!stream) return null;
      const pixFmt = stream.pix_fmt ?? null;
      const alphaTag = stream.tags?.alpha_mode === '1';
      return {
        pixelFormat: alphaTag && !hasAlphaPixFmt(pixFmt) ? 'yuva420p' : pixFmt,
        hasAlpha: hasAlphaPixFmt(pixFmt) || alphaTag,
      };
    } catch {
      return null;
    }
  };

  // For VP9 WebM with Matroska alpha_mode=1, modern ffprobe needs -c:v libvpx-vp9 to expose yuva420p.
  // Older bundled ffprobe builds reject -c:v with empty stdout + exit 0, so always fall back when no stream is parsed.
  if (codec === 'vp9') {
    const withDecoder = await exec(ffprobePath, [
      '-v', 'error',
      '-c:v', 'libvpx-vp9',
      '-select_streams', 'v:0',
      '-print_format', 'json',
      '-show_entries', 'stream=pix_fmt:stream_tags=alpha_mode',
      filePath,
    ]);
    if (withDecoder.exitCode === 0) {
      const parsed = parseOutput(withDecoder.stdout);
      if (parsed) return parsed;
    }
  }

  const res = await exec(ffprobePath, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-print_format', 'json',
    '-show_entries', 'stream=pix_fmt:stream_tags=alpha_mode',
    filePath,
  ]);
  if (res.exitCode !== 0) return { pixelFormat: null, hasAlpha: false };
  return parseOutput(res.stdout) ?? { pixelFormat: null, hasAlpha: false };
}

/**
 * Renders a Remotion composition (or subrange) with genuine alpha transparency (ProRes 4444 `.mov` or VP9 `.webm`)
 * so `bayaan composite` (or Kdenlive/Resolve via OTIO) can layer motion graphics cleanly over native 4K footage.
 */
export async function renderOverlay(
  options: RenderOverlayOptions,
  output: Output,
  overrides: Partial<RenderOverlayDeps> = {},
): Promise<RenderOverlayResult> {
  const deps: RenderOverlayDeps = { cwd: process.cwd(), exec: createExec(), remotion: {}, resolve: {}, ...overrides };
  const exec: ExecFn = (file, args, opts) => deps.exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });

  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? deps.cwd}`);
  }

  const outPath = path.resolve(deps.cwd, options.out);
  const outRoot = isWithin(projectDir, outPath) ? projectDir : isWithin(deps.cwd, outPath) ? deps.cwd : null;
  if (!outRoot || outPath === projectDir || outPath === path.resolve(deps.cwd)) {
    throw new BayaanError(`--out must be a file path inside the workspace or project directory; got ${options.out}.`);
  }
  const codec = parseOverlayCodec(options.codec, options.out);
  await assertNoSymlinkWithin(outRoot, outPath, 'write');
  const existingOut = await stat(outPath).catch(() => null);
  if (existingOut?.isDirectory()) {
    throw new BayaanError(`--out must be a file path, not an existing directory: ${options.out}`);
  }

  const entry = options.entry ?? DEFAULT_ENTRY;
  if (entry.startsWith('-')) {
    throw new BayaanError(`--entry must be a relative file path, not a flag: ${entry}`);
  }
  if (options.composition?.startsWith('-')) {
    throw new BayaanError(`--composition must be a composition ID, not a flag: ${options.composition}`);
  }
  const entryPath = path.resolve(projectDir, entry);
  if (!isWithin(projectDir, entryPath)) {
    throw new BayaanError(`--entry must stay inside the project directory (${projectDir}); got ${entry}.`);
  }
  await assertNoSymlinkWithin(projectDir, entryPath, 'read');
  const entryInfo = (() => {
    try {
      return statSync(entryPath);
    } catch {
      return undefined;
    }
  })();
  if (!entryInfo?.isFile()) {
    throw new BayaanError(`Entry point not found: ${entry} in ${projectDir} (pass --entry <file>).`);
  }

  const browserExecutable = resolveBrowserExecutable({
    flag: options.browserExecutable,
    env: deps.env ?? process.env,
    cwd: deps.cwd,
    platform: deps.platform,
  });

  const cli = resolveRemotionCli(projectDir, deps.remotion);
  const composition = selectComposition(
    await listCompositions(cli, exec, projectDir, entry, browserExecutable),
    options.composition,
  );
  const compositionDurationS = composition.durationInFrames / composition.fps;

  const fromS = options.from !== undefined ? parseZoomNumber('from', options.from) : 0;
  const toS = options.to !== undefined ? parseZoomNumber('to', options.to) : compositionDurationS;
  if (fromS < 0) {
    throw new BayaanError(`--from must be >= 0 (got ${options.from}).`);
  }
  if (toS <= fromS) {
    throw new BayaanError(`--to (${toS}s) must be strictly greater than --from (${fromS}s).`);
  }
  if (toS > compositionDurationS + 0.001) {
    throw new BayaanError(
      `--to (${toS}s) exceeds composition "${composition.id}" duration (${compositionDurationS.toFixed(3)}s).`,
    );
  }

  const startFrame = Math.min(composition.durationInFrames - 1, Math.round(fromS * composition.fps));
  const endFrame = Math.min(composition.durationInFrames - 1, Math.round(toS * composition.fps) - 1);
  if (startFrame > endFrame || startFrame >= composition.durationInFrames) {
    throw new BayaanError(
      `Invalid frame range ${startFrame}-${endFrame} for composition "${composition.id}" (${composition.durationInFrames} frames).`,
    );
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  const ext = path.extname(outPath);
  const nonce = randomBytes(6).toString('hex');
  const stagedOut = path.join(path.dirname(outPath), `.bayaan-overlay-${process.pid}-${nonce}${ext}`);
  const warnings: string[] = [];

  try {
    const args = overlayRenderArgs({
      entry,
      compositionId: composition.id,
      outPath: stagedOut,
      codec,
      ...(options.from !== undefined || options.to !== undefined ? { frames: { start: startFrame, end: endFrame } } : {}),
      ...(browserExecutable ? { browserExecutable } : {}),
      verbose: output.verbose,
    });
    const res = await exec(cli.command, [...cli.args, ...args], { cwd: projectDir });
    if (res.exitCode !== 0) throw remotionFailure('render', res);

    const ffprobe = await resolveFfprobe({ exec, ...deps.resolve });
    const probed = await probeOverlayAlpha(ffprobe.path, exec, stagedOut, codec);
    const pixelFormat = probed.pixelFormat ?? 'unknown';
    const hasAlpha = probed.hasAlpha;
    if (!hasAlpha) {
      warnings.push(
        probed.pixelFormat
          ? `Rendered overlay pixel format "${pixelFormat}" does not report an alpha channel; verify transparent root background in TSX.`
          : 'Could not verify overlay alpha channel via ffprobe; inspect the rendered file before compositing.',
      );
    }

    await rename(stagedOut, outPath);
    return renderOverlayResultSchema.parse({
      ok: true,
      project: displayPath(projectDir, deps.cwd),
      composition: composition.id,
      out: displayPath(outPath, deps.cwd),
      codec,
      pixelFormat,
      hasAlpha,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      frames: { start: startFrame, end: endFrame, count: endFrame - startFrame + 1 },
      browserExecutable: browserExecutable ?? null,
      warnings,
    });
  } catch (error) {
    await rm(stagedOut, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function runRenderOverlay(
  options: RenderOverlayOptions,
  output: Output,
  overrides: Partial<RenderOverlayDeps> = {},
): Promise<ExitCodeValue> {
  const result = await renderOverlay(options, output, overrides);
  output.result(result);
  output.info(
    `Rendered transparent overlay ${result.composition} (${result.codec} / ${result.pixelFormat}) → ${result.out} ` +
      `(${result.frames.count} frames @ ${result.fps} fps)`,
  );
  for (const warning of result.warnings) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

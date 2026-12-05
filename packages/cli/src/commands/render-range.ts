import { statSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { createExec, type ExecFn, type ExecResult } from '../ffmpeg/run.js';
import type { Output } from '../output.js';
import {
  checkRangeBounds,
  frameSelection,
  frameSpan,
  parseCompositions,
  planRenderFrames,
  renderDirName,
  selectComposition,
  uniqueFrames,
  type CompositionInfo,
} from '../render/range.js';
import {
  compositionsArgs,
  parseSequenceFrame,
  renderArgs,
  resolveRemotionCli,
  type RemotionCli,
  type RemotionCliLookup,
} from '../render/remotion.js';
import { displayPath, workspaceRoot } from '../workspace.js';
import { formatZoomSeconds, parseZoomNumber } from '../zoom/range.js';

export const DEFAULT_ENTRY = 'src/index.ts';
export const RENDER_JPEG_QUALITY = 90;
// No dot: Remotion rejects an image-sequence output directory whose name looks like it has an extension.
const STAGING_DIR = 'remotion-staging';

export interface RenderRangeOptions {
  from: string;
  to: string;
  fps?: string;
  composition?: string;
  entry?: string;
  project?: string;
  /** Programmatic only: shorten `to` to the composition end instead of rejecting a range past it. */
  clampToEnd?: boolean;
}

export interface RenderRangeDeps {
  cwd: string;
  exec: ExecFn;
  remotion: Partial<RemotionCliLookup>;
}

const compositionSchema = z.object({
  id: z.string(),
  fps: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  durationInFrames: z.number().int(),
});

const frameSchema = z.object({
  index: z.number().int(),
  timestamp: z.number(),
  /** Composition frame rendered for this timestamp. */
  frame: z.number().int(),
  file: z.string(),
});

/** `selected`: only the sampled frames were rendered; `span`: older Remotion, the covering span was rendered. */
const strategySchema = z.enum(['selected', 'span']);

export const renderRangeMetaSchema = z.object({
  version: z.literal(1),
  entry: z.string(),
  composition: compositionSchema,
  range: z.object({ from: z.number(), to: z.number() }),
  fps: z.number(),
  frameCount: z.number().int(),
  renderedFrames: z.number().int(),
  strategy: strategySchema,
  remotionVersion: z.string().nullable(),
  frames: z.array(frameSchema),
});

export const renderRangeResultSchema = z.object({
  ok: z.literal(true),
  project: z.string(),
  entry: z.string(),
  composition: compositionSchema,
  range: z.object({ from: z.number(), to: z.number() }),
  fps: z.number(),
  frameCount: z.number().int(),
  renderedFrames: z.number().int(),
  strategy: strategySchema,
  outDir: z.string(),
  meta: z.string(),
  frames: z.array(frameSchema),
});

export type RenderRangeMeta = z.infer<typeof renderRangeMetaSchema>;
export type RenderRangeResult = z.infer<typeof renderRangeResultSchema>;

function tail(text: string, lines = 12): string {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

function remotionFailure(what: string, result: ExecResult): BayaanError {
  return new BayaanError(`remotion ${what} failed (exit ${result.exitCode}):\n${tail(`${result.stdout}\n${result.stderr}`)}`);
}

function requireDirectory(dir: string, label: string): void {
  const info = (() => {
    try {
      return statSync(dir);
    } catch {
      return undefined;
    }
  })();
  if (!info?.isDirectory()) throw new BayaanError(`${label} not found: ${dir}`);
}



async function listCompositions(cli: RemotionCli, exec: ExecFn, projectDir: string, entry: string): Promise<CompositionInfo[]> {
  const result = await exec(cli.command, [...cli.args, ...compositionsArgs(entry)], { cwd: projectDir });
  if (result.exitCode !== 0) throw remotionFailure('compositions', result);
  const compositions = parseCompositions(result.stdout);
  if (compositions.length === 0) {
    throw new BayaanError(`Could not read any composition from \`remotion compositions\` output:\n${tail(result.stdout)}`);
  }
  return compositions;
}

/** Renders only the composition frames needed to sample `[from, to)` at `fps` into `.bayaan/renders/<from>-<to>@<fps>/`. */
export async function renderRange(
  options: RenderRangeOptions,
  output: Output,
  overrides: Partial<RenderRangeDeps> = {},
): Promise<RenderRangeResult> {
  const deps: RenderRangeDeps = { cwd: process.cwd(), exec: createExec(), remotion: {}, ...overrides };
  const exec: ExecFn = (file, args, opts) => deps.exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });

  const from = parseZoomNumber('from', options.from);
  let to = parseZoomNumber('to', options.to);
  const requestedFps = options.fps === undefined ? undefined : parseZoomNumber('fps', options.fps);
  checkRangeBounds({ from, to, fps: requestedFps });

  const projectDir = path.resolve(deps.cwd, options.project ?? '.');
  requireDirectory(projectDir, 'Project directory');
  const entry = options.entry ?? DEFAULT_ENTRY;
  const entryPath = path.resolve(projectDir, entry);
  const entryInfo = (() => {
    try {
      return statSync(entryPath);
    } catch {
      return undefined;
    }
  })();
  if (!entryInfo) {
    throw new BayaanError(`Entry point not found: ${entry} in ${projectDir} (pass --entry <file>).`);
  }
  if (!entryInfo.isFile()) {
    throw new BayaanError(`Entry point is not a regular file: ${entry} in ${projectDir} (pass --entry <file>).`);
  }

  const cli = resolveRemotionCli(projectDir, deps.remotion);
  output.debug(`Using @remotion/cli ${cli.version ?? '(unknown version)'} from ${cli.packageDir}`);
  const composition = selectComposition(await listCompositions(cli, exec, projectDir, entry), options.composition);
  if (options.clampToEnd) to = Math.min(to, composition.durationInFrames / composition.fps);
  if (from >= to) throw new BayaanError(`--from (${from}) is at or past the end of composition "${composition.id}".`);
  const range = { from, to, fps: requestedFps ?? composition.fps };
  const planned = planRenderFrames(range, composition);
  const frames = uniqueFrames(planned);

  const outDir = path.join(workspaceRoot(projectDir), 'renders', renderDirName(range));
  const stagingDir = path.join(outDir, STAGING_DIR);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });

  const render = (selection: string) =>
    exec(
      cli.command,
      [
        ...cli.args,
        ...renderArgs({
          entry,
          compositionId: composition.id,
          outDir: stagingDir,
          frames: selection,
          jpegQuality: RENDER_JPEG_QUALITY,
          verbose: output.verbose,
        }),
      ],
      { cwd: projectDir },
    );
  const selection = frameSelection(frames);
  let strategy: RenderRangeMeta['strategy'] = 'selected';
  let result = await render(selection);
  if (result.exitCode !== 0 && selection.includes(',') && /--frames/.test(`${result.stdout}${result.stderr}`)) {
    // Remotion before comma-separated --frames support: render the covering span and keep the sampled subset.
    output.debug('This Remotion version rejects a frame list; rendering the covering frame span instead.');
    strategy = 'span';
    result = await render(frameSpan(frames));
  }
  if (result.exitCode !== 0) throw remotionFailure('render', result);

  const rendered = new Map<number, string>();
  for (const name of await readdir(stagingDir)) {
    const frame = parseSequenceFrame(name);
    if (frame !== undefined) rendered.set(frame, path.join(stagingDir, name));
  }
  for (const item of planned) {
    const source = rendered.get(item.frame);
    if (!source) throw new BayaanError(`Remotion did not produce composition frame ${item.frame} (for ${item.timestamp}s).`);
    await copyFile(source, path.join(outDir, item.file));
  }
  await rm(stagingDir, { recursive: true, force: true });

  const metaPath = path.join(outDir, 'meta.json');
  const meta = renderRangeMetaSchema.parse({
    version: 1,
    entry,
    composition,
    range: { from, to },
    fps: range.fps,
    frameCount: planned.length,
    renderedFrames: frames.length,
    strategy,
    remotionVersion: cli.version,
    frames: planned,
  });
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  return renderRangeResultSchema.parse({
    ok: true,
    project: projectDir,
    entry,
    composition,
    range: { from, to },
    fps: range.fps,
    frameCount: planned.length,
    renderedFrames: frames.length,
    strategy,
    outDir,
    meta: metaPath,
    frames: planned,
  });
}

export async function runRenderRange(
  options: RenderRangeOptions,
  output: Output,
  overrides: Partial<RenderRangeDeps> = {},
): Promise<ExitCodeValue> {
  const result = await renderRange(options, output, overrides);
  output.result(result);
  const cwd = overrides.cwd ?? process.cwd();
  const { composition } = result;
  output.info(
    `Rendered ${composition.id} ${formatZoomSeconds(result.range.from)}–${formatZoomSeconds(result.range.to)}s @ ${result.fps} fps → ` +
      `${result.frameCount} frames (${result.renderedFrames} composition frames rendered)`,
  );
  output.info(`  frames: ${displayPath(result.outDir, cwd)}/`);
  output.info(`  meta:   ${displayPath(result.meta, cwd)}`);
  return ExitCode.Ok;
}

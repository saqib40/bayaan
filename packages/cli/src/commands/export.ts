import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { buildMltXml } from '../edit/mlt.js';
import { buildOtioTimeline } from '../edit/otio.js';
import { DEFAULT_EDIT_CONFIG, loadEditGraph, type ResolvedEdit, type ResolvedOverlay } from '../edit/schema.js';
import { BayaanError, ExitCode, MissingDependencyError, type ExitCodeValue } from '../errors.js';
import { listFilters, resolveFfmpeg, resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export interface ExportEditOptions {
  edit?: string;
  out: string;
  project?: string;
  relativePaths?: boolean;
  /** Pre-bake matted overlays into real ProRes 4444 alpha `.mov` clips so NLEs get native transparency without track-matte warnings. */
  bakeMattes?: boolean;
}

export interface ExportEditDeps {
  cwd: string;
  exec?: ExecFn;
  resolve?: Partial<ResolveDeps>;
}

const exportBaseSchema = z.object({
  ok: z.literal(true),
  edit: z.string(),
  out: z.string(),
  clips: z.number().int(),
  overlays: z.number().int(),
  duration: z.number(),
  fps: z.number(),
  warnings: z.array(z.string()).optional(),
});

export const bakedMatteEntrySchema = z.object({
  overlayId: z.string(),
  src: z.string(),
});

export const exportOtioResultSchema = exportBaseSchema.extend({
  format: z.literal('otio'),
  bakedMattes: z.array(bakedMatteEntrySchema).optional(),
});
export const exportMltResultSchema = exportBaseSchema.extend({ format: z.literal('mlt') });
export const exportEditResultSchema = z.union([exportOtioResultSchema, exportMltResultSchema]);

export type ExportOtioResult = z.infer<typeof exportOtioResultSchema>;
export type ExportMltResult = z.infer<typeof exportMltResultSchema>;
export type ExportEditResult = z.infer<typeof exportEditResultSchema>;

async function resolveSafeOutFile(projectDir: string, outArg: string, allowedExts: readonly string[]): Promise<string> {
  const outPath = path.resolve(projectDir, outArg);
  if (!isWithin(projectDir, outPath) || outPath === projectDir) {
    throw new BayaanError(`--out must be a file path inside the project directory (${projectDir}); got ${outArg}.`);
  }
  const ext = path.extname(outPath).toLowerCase();
  if (!allowedExts.includes(ext)) {
    throw new BayaanError(`--out must end with ${allowedExts.join(' or ')} (got ${outArg}).`);
  }
  await assertNoSymlinkWithin(projectDir, outPath, 'write');
  const existing = await stat(outPath).catch(() => null);
  if (existing?.isDirectory()) {
    throw new BayaanError(`--out must be a file path, not an existing directory: ${outArg}`);
  }
  return outPath;
}

async function writeAtomic(outPath: string, content: string): Promise<void> {
  await mkdir(path.dirname(outPath), { recursive: true });
  const nonce = randomBytes(6).toString('hex');
  const staged = path.join(path.dirname(outPath), `.bayaan-export-${process.pid}-${nonce}.tmp`);
  try {
    await writeFile(staged, content, 'utf8');
    await rename(staged, outPath);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
}

const WINDOWS_RESERVED_BASENAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function safeBakedFilename(overlayId: string, usedNames: Set<string>): string {
  const cleaned =
    /^[a-zA-Z0-9._-]+$/.test(overlayId) && overlayId !== '.' && overlayId !== '..'
      ? overlayId.replace(/\.+$/, '')
      : overlayId.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+|\.+$/g, '');
  const base = !cleaned || WINDOWS_RESERVED_BASENAMES.test(cleaned) ? `overlay_${cleaned || 'matte'}` : cleaned;
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix++}`;
  }
  usedNames.add(candidate.toLowerCase());
  return `${candidate}.mov`;
}

async function bakeOverlayMatteToProRes(
  tools: MediaTools,
  edit: ResolvedEdit,
  overlay: ResolvedOverlay,
  targetAbsPath: string,
): Promise<void> {
  const matte = overlay.matte;
  if (!matte) return;

  const [fgStat, matteStat] = await Promise.all([
    stat(overlay.absSrc).catch(() => null),
    stat(matte.absSrc).catch(() => null),
  ]);
  if (!fgStat?.isFile()) {
    throw new BayaanError(`Overlay "${overlay.id}" source file not found for --bake-mattes: ${overlay.src}`);
  }
  if (!matteStat?.isFile()) {
    throw new BayaanError(`Overlay "${overlay.id}" matte file not found for --bake-mattes: ${matte.src}`);
  }

  const ovSpeed = overlay.speed ?? 1;
  const ovSpeedChanged = overlay.kind === 'video' && Math.abs(ovSpeed - 1) > 1e-4;
  const ovSrcDur = roundSeconds(overlay.durationS * ovSpeed, 4);

  const inputArgs: string[] = [];
  if (overlay.kind === 'image') {
    inputArgs.push(
      '-f',
      'image2',
      '-pattern_type',
      'none',
      '-framerate',
      String(edit.fps),
      '-loop',
      '1',
      '-t',
      String(overlay.durationS),
      '-i',
      overlay.absSrc,
    );
  } else if (overlay.loop) {
    inputArgs.push('-stream_loop', '-1', '-i', overlay.absSrc);
  } else {
    inputArgs.push('-ss', String(overlay.inS), '-t', String(ovSrcDur), '-i', overlay.absSrc);
  }

  if (matte.kind === 'image') {
    inputArgs.push(
      '-f',
      'image2',
      '-pattern_type',
      'none',
      '-framerate',
      String(edit.fps),
      '-loop',
      '1',
      '-t',
      String(overlay.durationS),
      '-i',
      matte.absSrc,
    );
  } else {
    inputArgs.push('-ss', String(matte.inS), '-t', String(overlay.durationS), '-i', matte.absSrc);
  }

  const fgSteps: string[] = [];
  if (overlay.kind === 'video' && overlay.loop) {
    fgSteps.push(`trim=start=${overlay.inS}:duration=${ovSrcDur}`);
    fgSteps.push(ovSpeedChanged ? `setpts=(PTS-STARTPTS)/${ovSpeed}` : 'setpts=PTS-STARTPTS');
  } else if (ovSpeedChanged) {
    fgSteps.push(`setpts=(PTS-STARTPTS)/${ovSpeed}`);
  }
  fgSteps.push(`fps=${edit.fps}`, 'setsar=1');
  if (overlay.kind === 'video') {
    fgSteps.push('scale=in_color_matrix=bt709:out_color_matrix=bt709');
  }
  fgSteps.push('format=rgba', 'settb=AVTB', 'setpts=PTS-STARTPTS');

  const mattePostSteps = ['scale=out_range=pc', 'format=gray'];
  if (matte.invert) mattePostSteps.push('negate');
  mattePostSteps.push('settb=AVTB', 'setpts=PTS-STARTPTS');

  const filterComplex = [
    `[0:v:0]${fgSteps.join(',')}[fg_pre]`,
    `[1:v:0]fps=${edit.fps},setsar=1,settb=AVTB,setpts=PTS-STARTPTS[m_pre]`,
    '[m_pre][fg_pre]scale2ref=w=iw:h=ih[m_s][fg_s]',
    `[m_s]${mattePostSteps.join(',')}[m]`,
    '[fg_s][m]alphamerge[out]',
  ].join(';');

  const nonce = randomBytes(6).toString('hex');
  const staged = path.join(path.dirname(targetAbsPath), `.bayaan-bake-${process.pid}-${nonce}.mov`);
  try {
    await runFfmpeg(
      tools,
      [
        ...inputArgs,
        '-filter_complex',
        filterComplex,
        '-map',
        '[out]',
        '-t',
        String(overlay.durationS),
        '-c:v',
        'prores_ks',
        '-profile:v',
        '4444',
        '-pix_fmt',
        'yuva444p10le',
        '-alpha_bits',
        '16',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-an',
        staged,
      ],
      `baking ProRes 4444 alpha matte for overlay "${overlay.id}"`,
    );
    await rename(staged, targetAbsPath);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Exports `.bayaan/edit.json` to an OpenTimelineIO (`.otio`) timeline JSON file. */
export async function exportOtio(
  options: ExportEditOptions,
  overrides: Partial<ExportEditDeps> = {},
): Promise<ExportOtioResult> {
  const cwd = overrides.cwd ?? process.cwd();
  const projectDir = path.resolve(cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? cwd}`);
  }

  const editFile = options.edit ?? DEFAULT_EDIT_CONFIG;
  const outPath = await resolveSafeOutFile(projectDir, options.out, ['.otio']);
  const edit = await loadEditGraph(projectDir, editFile);

  let effectiveEdit: ResolvedEdit = edit;
  let bakedMattes: Array<{ overlayId: string; src: string }> | undefined;

  const mattedOverlays = edit.overlays.filter((o) => o.matte !== undefined);
  if (options.bakeMattes === true && mattedOverlays.length > 0) {
    const exec = overrides.exec ?? createExec();
    const resolveDeps = { exec, ...overrides.resolve };
    const [ffmpeg, ffprobe] = await Promise.all([resolveFfmpeg(resolveDeps), resolveFfprobe(resolveDeps)]);
    const tools: MediaTools = { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path, exec };

    const availableFilters = await listFilters(ffmpeg.path, exec);
    const neededFilters = ['alphamerge', 'scale2ref'];
    if (mattedOverlays.some((o) => o.matte?.invert)) neededFilters.push('negate');
    const missingFilters = neededFilters.filter((f) => !availableFilters.has(f));
    if (missingFilters.length > 0) {
      throw new MissingDependencyError(
        `FFmpeg at "${ffmpeg.path}" lacks filter(s) required for --bake-mattes: ${missingFilters.join(', ')}. Install a full FFmpeg build or set BAYAAN_FFMPEG.`,
      );
    }

    const outDir = path.dirname(outPath);
    const outStem = path.basename(outPath, path.extname(outPath));
    const mattesDir = path.join(outDir, `${outStem}-mattes`);
    if (!isWithin(projectDir, mattesDir)) {
      throw new BayaanError(`Baked mattes directory escapes project directory: ${mattesDir}`);
    }
    await assertNoSymlinkWithin(projectDir, mattesDir, 'write');
    await mkdir(mattesDir, { recursive: true });

    const usedNames = new Set<string>();
    const bakedByOverlayId = new Map<string, { relProjectSrc: string; absSrc: string }>();
    bakedMattes = [];

    for (const overlay of mattedOverlays) {
      const fileName = safeBakedFilename(overlay.id, usedNames);
      const bakedAbs = path.join(mattesDir, fileName);
      if (!isWithin(projectDir, bakedAbs)) {
        throw new BayaanError(`Baked matte path escapes project directory: ${bakedAbs}`);
      }
      await assertNoSymlinkWithin(projectDir, bakedAbs, 'write');
      const existing = await stat(bakedAbs).catch(() => null);
      if (existing?.isDirectory()) {
        throw new BayaanError(`Baked matte path is an existing directory: ${bakedAbs}`);
      }
      await bakeOverlayMatteToProRes(tools, edit, overlay, bakedAbs);
      const relProjectSrc = path.relative(projectDir, bakedAbs).split(path.sep).join('/');
      bakedByOverlayId.set(overlay.id, { relProjectSrc, absSrc: bakedAbs });
      bakedMattes.push({ overlayId: overlay.id, src: displayPath(bakedAbs, cwd) });
    }

    effectiveEdit = {
      ...edit,
      overlays: edit.overlays.map((overlay) => {
        const baked = bakedByOverlayId.get(overlay.id);
        if (!baked) return overlay;
        const cloned = { ...overlay };
        delete cloned.matte;
        return {
          ...cloned,
          src: baked.relProjectSrc,
          absSrc: baked.absSrc,
          kind: 'video' as const,
          inS: 0,
          speed: 1,
          loop: false,
        };
      }),
    };
  }

  const otio = buildOtioTimeline(effectiveEdit, { relativePaths: options.relativePaths });
  await writeAtomic(outPath, `${JSON.stringify(otio, null, 2)}\n`);

  const matteCount = effectiveEdit.overlays.filter((o) => o.matte !== undefined).length;
  const warnings =
    matteCount > 0
      ? [
          `${matteCount} overlay(s) define a grayscale luma matte; OTIO stores matte paths under metadata.bayaan.matte only (NLEs will not auto-bind track mattes). For portable NLE transparency, pass \`--bake-mattes\` or export with \`bayaan cutout --fg-out <fg.mov>\` and reference the alpha .mov directly.`,
        ]
      : undefined;

  return exportOtioResultSchema.parse({
    ok: true,
    format: 'otio',
    edit: displayPath(path.resolve(projectDir, editFile), cwd),
    out: displayPath(outPath, cwd),
    clips: effectiveEdit.clips.length,
    overlays: effectiveEdit.overlays.length,
    duration: effectiveEdit.durationS,
    fps: effectiveEdit.fps,
    ...(bakedMattes ? { bakedMattes } : {}),
    ...(warnings ? { warnings } : {}),
  });
}

/** Exports `.bayaan/edit.json` to an MLT / Kdenlive XML file (`.mlt` or `.kdenlive`). */
export async function exportMlt(
  options: ExportEditOptions,
  overrides: Partial<ExportEditDeps> = {},
): Promise<ExportMltResult> {
  const cwd = overrides.cwd ?? process.cwd();
  const projectDir = path.resolve(cwd, options.project ?? '.');
  const projectStat = await stat(projectDir).catch(() => null);
  if (!projectStat?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? cwd}`);
  }

  const editFile = options.edit ?? DEFAULT_EDIT_CONFIG;
  const outPath = await resolveSafeOutFile(projectDir, options.out, ['.mlt', '.kdenlive']);
  const edit = await loadEditGraph(projectDir, editFile);
  const xml = buildMltXml(edit, { relativePaths: options.relativePaths });
  await writeAtomic(outPath, xml);

  return exportMltResultSchema.parse({
    ok: true,
    format: 'mlt',
    edit: displayPath(path.resolve(projectDir, editFile), cwd),
    out: displayPath(outPath, cwd),
    clips: edit.clips.length,
    overlays: edit.overlays.length,
    duration: edit.durationS,
    fps: edit.fps,
  });
}

export async function runExportOtio(
  options: ExportEditOptions,
  output: Output,
  overrides: Partial<ExportEditDeps> = {},
): Promise<ExitCodeValue> {
  const baseExec = overrides.exec ?? createExec();
  const loggedExec: ExecFn = (file, args, opts) =>
    baseExec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts });
  const result = await exportOtio(options, {
    ...overrides,
    exec: loggedExec,
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  output.result(result);
  const bakedPart = result.bakedMattes?.length ? `, ${result.bakedMattes.length} baked ProRes 4444 matte(s)` : '';
  output.info(
    `Exported OpenTimelineIO timeline → ${result.out} (${result.clips} clips, ${result.overlays} overlays${bakedPart}, ${result.duration}s @ ${result.fps} fps)`,
  );
  for (const warning of result.warnings ?? []) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

export async function runExportMlt(
  options: ExportEditOptions,
  output: Output,
  overrides: Partial<ExportEditDeps> = {},
): Promise<ExitCodeValue> {
  const result = await exportMlt(options, overrides);
  output.result(result);
  output.info(`Exported MLT/Kdenlive project → ${result.out} (${result.clips} clips, ${result.overlays} overlays, ${result.duration}s @ ${result.fps} fps)`);
  for (const warning of result.warnings ?? []) output.error(`warning: ${warning}`);
  return ExitCode.Ok;
}

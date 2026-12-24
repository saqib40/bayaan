import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { buildMltXml } from '../edit/mlt.js';
import { buildOtioTimeline } from '../edit/otio.js';
import { DEFAULT_EDIT_CONFIG, loadEditGraph } from '../edit/schema.js';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export interface ExportEditOptions {
  edit?: string;
  out: string;
  project?: string;
  relativePaths?: boolean;
}

export interface ExportEditDeps {
  cwd: string;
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

export const exportOtioResultSchema = exportBaseSchema.extend({ format: z.literal('otio') });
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
  const otio = buildOtioTimeline(edit, { relativePaths: options.relativePaths });
  await writeAtomic(outPath, `${JSON.stringify(otio, null, 2)}\n`);

  const matteCount = edit.overlays.filter((o) => o.matte !== undefined).length;
  const warnings =
    matteCount > 0
      ? [
          `${matteCount} overlay(s) define a grayscale luma matte; OTIO stores matte paths under metadata.bayaan.matte only (NLEs will not auto-bind track mattes). For portable NLE transparency, export with \`bayaan cutout --fg-out <fg.mov>\` and reference the alpha .mov directly.`,
        ]
      : undefined;

  return exportOtioResultSchema.parse({
    ok: true,
    format: 'otio',
    edit: displayPath(path.resolve(projectDir, editFile), cwd),
    out: displayPath(outPath, cwd),
    clips: edit.clips.length,
    overlays: edit.overlays.length,
    duration: edit.durationS,
    fps: edit.fps,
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

  const matteCount = edit.overlays.filter((o) => o.matte !== undefined).length;
  const warnings =
    matteCount > 0
      ? [
          `${matteCount} overlay(s) define a grayscale luma matte, which MLT/Kdenlive export does not bind automatically (the overlay will render opaque). Use \`bayaan composite --engine ffmpeg\` or export alpha cutouts via \`bayaan cutout --fg-out <fg.mov>\`.`,
        ]
      : undefined;

  return exportMltResultSchema.parse({
    ok: true,
    format: 'mlt',
    edit: displayPath(path.resolve(projectDir, editFile), cwd),
    out: displayPath(outPath, cwd),
    clips: edit.clips.length,
    overlays: edit.overlays.length,
    duration: edit.durationS,
    fps: edit.fps,
    ...(warnings ? { warnings } : {}),
  });
}

export async function runExportOtio(
  options: ExportEditOptions,
  output: Output,
  overrides: Partial<ExportEditDeps> = {},
): Promise<ExitCodeValue> {
  const result = await exportOtio(options, overrides);
  output.result(result);
  output.info(`Exported OpenTimelineIO timeline → ${result.out} (${result.clips} clips, ${result.overlays} overlays, ${result.duration}s @ ${result.fps} fps)`);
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

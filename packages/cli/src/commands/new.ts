import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfmpeg, type ResolveDeps } from '../ffmpeg/resolve.js';
import { exec as defaultExec, type ExecFn } from '../ffmpeg/run.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin } from '../safety.js';
import { ensureGitignore } from '../init/gitignore.js';
import { extractReferenceAudio } from '../scaffold/audio.js';
import { copyReference, loadReference, resolveReference } from '../scaffold/reference.js';
import { buildLyricsTimeline, parseSubtitles, renderLyricsModule } from '../scaffold/subtitles.js';
import { compositionIdFor, referenceFrames, renderProject } from '../scaffold/templates.js';
import { buildTimeline } from '../scaffold/timeline.js';
import { displayPath, slugify, WORKSPACE_DIR } from '../workspace.js';

export const REMOTION_LICENSE_URL = 'https://remotion.dev/license';
export const REMOTION_LICENSE_NOTICE =
  'Remotion is free for individuals and companies of up to 3 people; ' +
  `companies with more than 3 people need a Remotion company license: ${REMOTION_LICENSE_URL}`;

/** Entries that may already exist in a target directory without counting as "non-empty". */
export const IGNORED_ENTRIES: readonly string[] = [WORKSPACE_DIR, '.git'];

export interface NewOptions {
  fromRef: string;
  force?: boolean;
  srt?: string;
}

export const newResultSchema = z.object({
  ok: z.literal(true),
  directory: z.string(),
  reference: z.object({
    name: z.string(),
    directory: z.string(),
    copiedFrom: z.string().nullable(),
  }),
  composition: z.object({
    id: z.string(),
    fps: z.number(),
    width: z.number().int(),
    height: z.number().int(),
    durationInFrames: z.number().int(),
  }),
  counts: z.object({
    scenes: z.number().int(),
    beats: z.number().int(),
    cues: z.number().int().optional(),
    pauses: z.number().int().optional(),
  }),
  audio: z.string().nullable(),
  lyrics: z.string().nullable().optional(),
  files: z.array(z.string()),
  warnings: z.array(z.string()),
  nextSteps: z.array(z.string()),
  license: z.object({ notice: z.string(), url: z.literal(REMOTION_LICENSE_URL) }),
});

export type NewResult = z.infer<typeof newResultSchema>;

export interface NewDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
}

/** Throws unless `dir` is missing, empty, or holds only {@link IGNORED_ENTRIES} (or `force` is set). */
export async function assertWritableTarget(dir: string, force: boolean, cwd: string = process.cwd()): Promise<void> {
  const info = await stat(dir).catch(() => undefined);
  if (!info) return;
  if (!info.isDirectory()) throw new BayaanError(`${displayPath(dir, cwd)} exists and is not a directory.`);
  if (force) return;
  const entries = (await readdir(dir)).filter((entry) => !IGNORED_ENTRIES.includes(entry));
  if (entries.length > 0) {
    throw new BayaanError(
      `${displayPath(dir, cwd)} is not empty (${entries.slice(0, 3).join(', ')}${entries.length > 3 ? ', …' : ''}). ` +
        'Pass --force to scaffold into it anyway; generated files overwrite existing ones with the same name.',
    );
  }
}

/** Scaffolds a Remotion project in `dir` (default: cwd) whose timing, size and palette match a reference. */
export async function scaffoldProject(
  dir: string | undefined,
  options: NewOptions,
  overrides: Partial<NewDeps> = {},
): Promise<NewResult> {
  const deps: NewDeps = { cwd: process.cwd(), exec: defaultExec, resolve: {}, ...overrides };
  const projectDir = path.resolve(deps.cwd, dir ?? '.');
  const rel = (target: string) => displayPath(target, deps.cwd);

  const ref = await resolveReference(options.fromRef, projectDir, deps.cwd);
  await assertWritableTarget(projectDir, options.force ?? false, deps.cwd);
  const data = await loadReference(ref.copyFrom ?? ref.dir);

  await mkdir(projectDir, { recursive: true });
  if (ref.copyFrom) await copyReference(ref.copyFrom, ref.dir);

  const warnings: string[] = [];
  let audio: string | null = null;
  if (data.meta.audioStreams.length > 0) {
    const ffmpeg = await resolveFfmpeg({ exec: deps.exec, ...deps.resolve });
    const extraction = await extractReferenceAudio(
      { ffmpeg: ffmpeg.path, exec: deps.exec },
      data.meta,
      path.join(projectDir, 'public', 'audio'),
      data.source ?? data.meta.source,
    );
    if (extraction.status === 'extracted') {
      audio = path.relative(path.join(projectDir, 'public'), extraction.file).split(path.sep).join('/');
    } else if (extraction.status === 'skipped') {
      warnings.push(extraction.reason);
    }
  }

  const timeline = buildTimeline({
    scenes: data.scenes.scenes,
    beats: data.beats?.beats ?? [],
    fps: data.meta.fps,
    duration: data.meta.duration,
  });

  let lyricsFile: string | null = null;
  let cueCount: number | undefined;
  let pauseCount: number | undefined;
  let parsedCues: ReturnType<typeof parseSubtitles> | null = null;
  if (options.srt !== undefined) {
    const srtPath = path.resolve(deps.cwd, options.srt);
    const srtInfo = await stat(srtPath).catch(() => undefined);
    if (!srtInfo?.isFile()) {
      throw new BayaanError(`Subtitle file not found: ${options.srt}`);
    }
    parsedCues = parseSubtitles(await readFile(srtPath, 'utf8'));
  }

  const framesDir = data.framesDir
    ? path.posix.join(WORKSPACE_DIR, 'reference', ref.name, 'frames', path.basename(data.framesDir))
    : null;
  const compositionId = compositionIdFor(ref.name);
  const files = await renderProject({
    packageName: slugify(path.basename(projectDir)) || `${ref.name}-video`,
    compositionId,
    referenceName: ref.name,
    referenceDuration: data.meta.duration,
    width: data.meta.width,
    height: data.meta.height,
    timeline,
    palette: data.palette,
    framesDir,
    frames: referenceFrames(data.frameNames),
    audio,
  });
  if (parsedCues) {
    const { cues, vocalPauses } = buildLyricsTimeline(parsedCues, timeline.fps, timeline.durationInFrames);
    cueCount = cues.length;
    pauseCount = vocalPauses.length;
    lyricsFile = 'src/lyrics.ts';
    files.set(lyricsFile, renderLyricsModule(cues, vocalPauses, path.basename(options.srt!)));
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(projectDir, WORKSPACE_DIR, 'backups', stamp);
  let backups = 0;
  for (const [file, content] of files) {
    const target = path.join(projectDir, ...file.split('/'));
    await assertNoSymlinkWithin(projectDir, target, 'write');
    const info = await stat(target).catch(() => undefined);

    // A scaffolded .gitignore is merged, never replaced, so a project's own ignore rules survive --force.
    if (file === '.gitignore' && info?.isFile()) {
      await ensureGitignore(target);
      continue;
    }

    if (info?.isFile()) {
      const existing = await readFile(target);
      if (!existing.equals(Buffer.from(content, 'utf8'))) {
        const backup = path.join(backupDir, ...file.split('/'));
        await mkdir(path.dirname(backup), { recursive: true });
        await copyFile(target, backup);
        backups += 1;
      }
    }

    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  if (backups > 0) {
    const where = displayPath(backupDir, deps.cwd);
    warnings.push(`backed up ${backups} existing file${backups === 1 ? '' : 's'} to ${where}/ before overwriting.`);
  }

  const nextSteps = [
    ...(projectDir === path.resolve(deps.cwd) ? [] : [`cd ${rel(projectDir)}`]),
    'npm install',
    'npm run dev',
  ];
  const generated = [...files.keys(), ...(audio ? [`public/${audio}`] : [])].sort();
  return newResultSchema.parse({
    ok: true,
    directory: rel(projectDir),
    reference: { name: ref.name, directory: rel(ref.dir), copiedFrom: ref.copyFrom ? rel(ref.copyFrom) : null },
    composition: {
      id: compositionId,
      fps: timeline.fps,
      width: data.meta.width,
      height: data.meta.height,
      durationInFrames: timeline.durationInFrames,
    },
    counts: {
      scenes: timeline.scenes.length,
      beats: timeline.beats.length,
      ...(cueCount !== undefined ? { cues: cueCount, pauses: pauseCount } : {}),
    },
    audio: audio ? `public/${audio}` : null,
    ...(lyricsFile !== null ? { lyrics: lyricsFile } : {}),
    files: generated,
    warnings,
    nextSteps,
    license: { notice: REMOTION_LICENSE_NOTICE, url: REMOTION_LICENSE_URL },
  });
}

export async function runNew(
  output: Output,
  dir: string | undefined,
  options: NewOptions,
  overrides: Partial<NewDeps> = {},
): Promise<ExitCodeValue> {
  const result = await scaffoldProject(dir, options, {
    ...overrides,
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });
  const { composition, counts } = result;
  output.result(result);
  output.info(`Scaffolded Remotion project → ${result.directory}/`);
  output.info(
    `  reference   ${result.reference.name} → ${result.reference.directory}/` +
      (result.reference.copiedFrom ? ` (copied from ${result.reference.copiedFrom}/)` : ''),
  );
  output.info(
    `  composition ${composition.id} · ${composition.fps} fps · ${composition.width}x${composition.height} · ` +
      `${composition.durationInFrames} frames`,
  );
  output.info(`  timeline    ${counts.scenes} scene${counts.scenes === 1 ? '' : 's'} · ${counts.beats} beats → src/timeline.ts`);
  if (result.lyrics) {
    output.info(
      `  lyrics      ${counts.cues ?? 0} cue${counts.cues === 1 ? '' : 's'} · ${counts.pauses ?? 0} pause${counts.pauses === 1 ? '' : 's'} → ${result.lyrics}`,
    );
  }
  output.info(`  audio       ${result.audio ?? 'none'}`);
  for (const warning of result.warnings) output.error(`warning: ${warning}`);
  output.info('');
  output.info('Next steps:');
  for (const step of result.nextSteps) output.info(`  ${step}`);
  output.info('');
  output.info(`Note: ${result.license.notice}`);
  return ExitCode.Ok;
}

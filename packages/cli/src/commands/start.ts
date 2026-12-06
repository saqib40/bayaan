import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import type { ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import type { Output } from '../output.js';
import { isWithin, assertNoSymlinkWithin } from '../safety.js';
import { displayPath } from '../workspace.js';
import {
  analyzeOptionsSchema,
  analyzeResultSchema,
  analyzeVideo,
  assertLocalVideoInput,
  resolveReferenceName,
} from './analyze.js';
import { initProject, initResultSchema, type AgentPrompt } from './init.js';
import { assertWritableTarget, newResultSchema, REMOTION_LICENSE_NOTICE, scaffoldProject } from './new.js';

const NPM_INSTALL_TIMEOUT_MS = 300_000;

export interface StartOptions {
  name?: string;
  fps?: string;
  sceneThreshold?: string;
  srt?: string;
  agents?: string;
  yes?: boolean;
  force?: boolean;
  install?: boolean;
}

export interface StartDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  interactive: boolean;
  prompt?: AgentPrompt;
  skillsDir?: string;
}

export const startResultSchema = z.object({
  ok: z.literal(true),
  directory: z.string(),
  reference: analyzeResultSchema,
  project: newResultSchema,
  init: initResultSchema,
  installed: z.boolean(),
  prompt: z.string(),
  nextSteps: z.array(z.string()),
  warnings: z.array(z.string()),
  license: newResultSchema.shape.license,
});

export type StartResult = z.infer<typeof startResultSchema>;

/** Locates npm's JS CLI entry next to `process.execPath` so `npm install` runs without a shell on Windows too. */
function resolveNpmCommand(): { command: string; prefixArgs: string[] } {
  const fromEnv = process.env.npm_execpath;
  const candidates = [
    fromEnv && path.basename(fromEnv) === 'npm-cli.js' ? path.dirname(fromEnv) : undefined,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin'),
  ];
  for (const dir of candidates) {
    const script = dir && path.join(dir, 'npm-cli.js');
    if (script && existsSync(script)) return { command: process.execPath, prefixArgs: [script] };
  }
  return { command: 'npm', prefixArgs: [] };
}

export function buildAgentPrompt(refName: string): string {
  return (
    `Follow the bayaan-workflow skill. The reference is already analyzed as "${refName}" and this Remotion project is ` +
    'scaffolded. Study the reference, ask me for my brand, copy and assets, write the style spec and brief, then ' +
    'build the scenes. Use check, zoom and diff to repair timing and motion. Stop for review before committing ' +
    'the 1:1 checkpoint or improvising. Keep all reference media local.'
  );
}

/** One-command onboarding: checks local video, analyzes it, scaffolds Remotion, installs skills, and optionally runs `npm install`. */
export async function startProject(
  video: string,
  dir: string | undefined,
  options: StartOptions = {},
  overrides: Partial<StartDeps> = {},
): Promise<StartResult> {
  const deps: StartDeps = {
    cwd: process.cwd(),
    exec: createExec(),
    resolve: {},
    interactive: false,
    ...overrides,
  };

  const parsedAnalyze = analyzeOptionsSchema.safeParse({
    fps: options.fps,
    name: options.name,
    sceneThreshold: options.sceneThreshold,
  });
  if (!parsedAnalyze.success) {
    const issue = parsedAnalyze.error.issues[0];
    throw new BayaanError(`Invalid option ${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid value'}`);
  }

  const videoPath = path.resolve(deps.cwd, video);
  await assertLocalVideoInput(video, videoPath);
  const refName = resolveReferenceName(video, options.name);
  const projectDir = path.resolve(deps.cwd, dir ?? refName);
  const relDir = displayPath(projectDir, deps.cwd);

  if (isWithin(deps.cwd, projectDir)) {
    await assertNoSymlinkWithin(deps.cwd, projectDir, 'write');
  }
  await assertWritableTarget(projectDir, options.force ?? false, deps.cwd);
  await mkdir(projectDir, { recursive: true });

  const analyzeRes = await analyzeVideo(videoPath, parsedAnalyze.data, {
    cwd: projectDir,
    exec: deps.exec,
    resolve: deps.resolve,
  });

  const resolvedSrt = options.srt ? path.resolve(deps.cwd, options.srt) : undefined;
  const projectRes = await scaffoldProject(
    '.',
    { fromRef: refName, force: true, ...(resolvedSrt ? { srt: resolvedSrt } : {}) },
    { cwd: projectDir, exec: deps.exec, resolve: deps.resolve },
  );

  const initRes = await initProject(
    { dir: '.', agents: options.agents, yes: options.yes },
    {
      cwd: projectDir,
      interactive: deps.interactive,
      ...(deps.prompt ? { prompt: deps.prompt } : {}),
      ...(deps.skillsDir ? { skillsDir: deps.skillsDir } : {}),
    },
  );

  let installed = false;
  if (options.install) {
    const npm = resolveNpmCommand();
    const res = await deps.exec(npm.command, [...npm.prefixArgs, 'install', '--no-audit', '--no-fund'], {
      cwd: projectDir,
      timeout: NPM_INSTALL_TIMEOUT_MS,
    });
    if (res.exitCode !== 0) {
      const detail = `${res.stdout}\n${res.stderr}`.trim().split(/\r?\n/).slice(-8).join('\n');
      throw new BayaanError(`npm install failed in ${relDir} (exit ${res.exitCode})${detail ? `:\n${detail}` : ''}`);
    }
    installed = true;
  }

  const inCwd = projectDir === path.resolve(deps.cwd);
  const nextSteps = [
    ...(inCwd ? [] : [`cd ${relDir}`]),
    ...(installed ? [] : ['npm install']),
    'npx skills add remotion-dev/skills',
    'npm run dev',
  ];

  return startResultSchema.parse({
    ok: true,
    directory: relDir,
    reference: analyzeRes,
    project: projectRes,
    init: initRes,
    installed,
    prompt: buildAgentPrompt(refName),
    nextSteps,
    warnings: projectRes.warnings,
    license: projectRes.license,
  });
}

export async function runStart(
  output: Output,
  video: string,
  dir: string | undefined,
  options: StartOptions,
  overrides: Partial<StartDeps> = {},
): Promise<ExitCodeValue> {
  const exec = createExec();
  const result = await startProject(video, dir, options, {
    interactive: Boolean(process.stdin.isTTY) && !output.json,
    exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
    ...overrides,
    resolve: {
      log: (message) => output.debug(message),
      ...overrides.resolve,
    },
  });

  output.result(result);
  const { reference, project, init } = result;
  output.info(`Started Bayaan project in ${result.directory}/ (from ${path.basename(reference.video)})`);
  output.info(
    `  reference   ${reference.name} (${reference.meta.duration}s · ${reference.meta.width}x${reference.meta.height} · ${reference.counts.scenes} scenes, ${reference.counts.cuts} cuts)`,
  );
  output.info(`  composition ${project.composition.id} (${project.composition.durationInFrames} frames @ ${project.composition.fps} fps)`);
  output.info(`  skills      ${init.agents.map((a) => a.label).join(', ')} (${init.summary.created} created, ${init.summary.updated} updated)`);
  if (result.installed) output.info('  deps        npm install completed');
  for (const warning of result.warnings) output.info(`  warning     ${warning}`);
  output.info('');
  output.info(`Note: ${REMOTION_LICENSE_NOTICE}`);
  output.info('');
  output.info('Next steps:');
  for (const step of result.nextSteps) output.info(`  ${step}`);
  output.info('');
  output.info('Agent prompt:');
  output.info(`  ${result.prompt}`);
  return ExitCode.Ok;
}

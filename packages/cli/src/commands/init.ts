import { stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import { AGENT_IDS, agentTarget, DEFAULT_AGENTS, detectAgents, isAgentId, parseAgentList, type AgentId } from '../init/agents.js';
import { ensureGitignore } from '../init/gitignore.js';
import { loadSkills, planSkillFiles, resolveSkillsDir, writeIfChanged, type FileStatus } from '../init/skills.js';
import { ensureEnvExample } from '../stt/env.js';
import type { Output } from '../output.js';
import { assertNoSymlinkWithin } from '../safety.js';
import { displayPath } from '../workspace.js';

export interface InitOptions {
  /** Comma-separated agent list; skips detection and the prompt. */
  agents?: string;
  /** Project directory (default: cwd). */
  dir?: string;
  /** Never prompt: install for detected agents, else all default agents. */
  yes?: boolean;
}

const agentIdSchema = z.enum(AGENT_IDS as [AgentId, ...AgentId[]]);
const fileStatusSchema = z.enum(['created', 'updated', 'unchanged']);

export const initResultSchema = z.object({
  ok: z.literal(true),
  directory: z.string(),
  /** How the agents were chosen: `--agents`, project markers, the interactive prompt, or the all-agents default. */
  selection: z.enum(['flag', 'detected', 'prompt', 'default']),
  detected: z.array(agentIdSchema),
  agents: z.array(z.object({ id: agentIdSchema, label: z.string(), directory: z.string() })),
  skills: z.array(z.string()),
  files: z.array(z.object({ agent: agentIdSchema, skill: z.string(), path: z.string(), status: fileStatusSchema })),
  gitignore: z.object({ path: z.string(), status: fileStatusSchema, added: z.array(z.string()) }),
  envExample: z.object({ path: z.string(), status: fileStatusSchema }).optional(),
  summary: z.object({ created: z.number().int(), updated: z.number().int(), unchanged: z.number().int() }),
  nextSteps: z.array(z.string()),
});

export type InitResult = z.infer<typeof initResultSchema>;

export type AgentPrompt = (choices: { id: AgentId; label: string }[]) => Promise<AgentId[]>;

export interface InitDeps {
  cwd: string;
  /** Whether the user can answer a prompt (stdin is a TTY and output is not --json). */
  interactive: boolean;
  prompt: AgentPrompt;
  skillsDir: string;
}

export const NEXT_STEPS: readonly string[] = [
  'bayaan doctor                         # check ffmpeg/ffprobe and Remotion',
  'bayaan analyze <video>                # analyze your reference video',
  'npx skills add remotion-dev/skills    # add the official remotion-best-practices skill',
];

/** Parses a prompt answer: numbers or agent names separated by commas/spaces; empty = all default agents. */
export function parseAgentAnswer(answer: string, choices: readonly AgentId[]): AgentId[] {
  const tokens = answer.split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 0) return [...DEFAULT_AGENTS];
  const picked = new Set<AgentId>();
  for (const token of tokens) {
    const index = Number(token);
    const agent = Number.isInteger(index) ? choices[index - 1] : isAgentId(token.toLowerCase()) ? (token.toLowerCase() as AgentId) : undefined;
    if (!agent) throw new BayaanError(`unknown choice "${token}"`);
    picked.add(agent);
  }
  return AGENT_IDS.filter((agent) => picked.has(agent));
}

/** Minimal readline multi-select on stdin/stderr. */
export const readlinePrompt: AgentPrompt = async (choices) => {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    process.stderr.write('No coding agent detected in this project. Install bayaan skills for:\n');
    choices.forEach((choice, index) => process.stderr.write(`  ${index + 1}) ${choice.label} (${choice.id})\n`));
    for (let attempt = 0; ; attempt++) {
      const answer = await rl.question('Numbers or names, comma-separated [all]: ');
      try {
        return parseAgentAnswer(answer, choices.map((choice) => choice.id));
      } catch (error) {
        if (attempt >= 2) throw error;
        process.stderr.write(`${(error as Error).message}\n`);
      }
    }
  } finally {
    rl.close();
  }
};

async function selectAgents(
  projectDir: string,
  options: InitOptions,
  deps: InitDeps,
): Promise<{ agents: AgentId[]; selection: InitResult['selection']; detected: AgentId[] }> {
  const detected = detectAgents(projectDir);
  if (options.agents !== undefined) return { agents: parseAgentList(options.agents), selection: 'flag', detected };
  if (detected.length > 0) return { agents: detected, selection: 'detected', detected };
  if (deps.interactive && !options.yes) {
    const agents = await deps.prompt(DEFAULT_AGENTS.map((id) => ({ id, label: agentTarget(id).label })));
    if (agents.length > 0) return { agents, selection: 'prompt', detected };
  }
  return { agents: [...DEFAULT_AGENTS], selection: 'default', detected };
}

/** Installs the bayaan skills for the selected agents into `options.dir` and adds the `.gitignore` entries. */
export async function initProject(options: InitOptions = {}, overrides: Partial<InitDeps> = {}): Promise<InitResult> {
  const deps: InitDeps = {
    cwd: process.cwd(),
    interactive: false,
    prompt: readlinePrompt,
    skillsDir: overrides.skillsDir ?? resolveSkillsDir(),
    ...overrides,
  };
  const projectDir = path.resolve(deps.cwd, options.dir ?? '.');
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) throw new BayaanError(`${displayPath(projectDir, deps.cwd)} is not a directory.`);

  const { agents, selection, detected } = await selectAgents(projectDir, options, deps);
  const skills = await loadSkills(deps.skillsDir);

  const files: InitResult['files'] = [];
  for (const agent of agents) {
    for (const file of await planSkillFiles(agent, skills)) {
      const target = path.join(projectDir, ...file.path.split('/'));
      await assertNoSymlinkWithin(projectDir, target, 'write');
      const status = await writeIfChanged(target, file.content);
      files.push({ agent, skill: file.skill, path: file.path, status });
    }
  }
  const gitignorePath = path.join(projectDir, '.gitignore');
  await assertNoSymlinkWithin(projectDir, gitignorePath, 'write');
  const gitignore = await ensureGitignore(gitignorePath);
  const envExamplePath = path.join(projectDir, '.env.example');
  await assertNoSymlinkWithin(projectDir, envExamplePath, 'write');
  const envExampleStatus = await ensureEnvExample(envExamplePath);

  const count = (status: FileStatus) =>
    files.filter((file) => file.status === status).length +
    (gitignore.status === status ? 1 : 0) +
    (envExampleStatus === status ? 1 : 0);
  return initResultSchema.parse({
    ok: true,
    directory: displayPath(projectDir, deps.cwd),
    selection,
    detected,
    agents: agents.map((id) => ({ id, label: agentTarget(id).label, directory: agentTarget(id).dir })),
    skills: skills.map((skill) => skill.name),
    files,
    gitignore: { path: '.gitignore', ...gitignore },
    envExample: { path: '.env.example', status: envExampleStatus },
    summary: { created: count('created'), updated: count('updated'), unchanged: count('unchanged') },
    nextSteps: NEXT_STEPS.map((step) => step.replace(/\s+#.*$/, '')),
  });
}

const SELECTION_LABEL: Record<InitResult['selection'], string> = {
  flag: 'from --agents',
  detected: 'detected',
  prompt: 'selected',
  default: 'none detected: installing for all',
};

export async function runInit(output: Output, options: InitOptions, overrides: Partial<InitDeps> = {}): Promise<ExitCodeValue> {
  const result = await initProject(options, {
    interactive: Boolean(process.stdin.isTTY) && !output.json,
    ...overrides,
  });
  output.result(result);
  output.info(`Installing ${result.skills.length} bayaan skills into ${result.directory}/`);
  output.info(`  agents (${SELECTION_LABEL[result.selection]}): ${result.agents.map((agent) => `${agent.label} → ${agent.directory}/`).join(', ')}`);
  for (const file of result.files) output.info(`  ${file.status.padEnd(9)} ${file.path}`);
  const { gitignore } = result;
  output.info(`  ${gitignore.status.padEnd(9)} ${gitignore.path}${gitignore.added.length ? ` (+${gitignore.added.length} entries)` : ''}`);
  if (result.envExample) {
    output.info(`  ${result.envExample.status.padEnd(9)} ${result.envExample.path}`);
  }
  const { created, updated, unchanged } = result.summary;
  output.info(`${created} created, ${updated} updated, ${unchanged} unchanged. Re-run \`bayaan init\` after upgrading bayaan.`);
  output.info('');
  output.info('Next steps:');
  for (const step of NEXT_STEPS) output.info(`  ${step}`);
  return ExitCode.Ok;
}

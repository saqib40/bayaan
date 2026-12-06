import { existsSync } from 'node:fs';
import path from 'node:path';
import { BayaanError } from '../errors.js';

/**
 * Project-level skill locations per coding agent (verified 2026-11-30):
 * - Claude Code: `.claude/skills/<name>/SKILL.md` — https://code.claude.com/docs/en/skills
 * - GitHub Copilot: `.github/skills/<name>/SKILL.md` (also reads `.claude/skills`, `.agents/skills`)
 *   — https://docs.github.com/en/copilot/concepts/customizations/agent-skills
 * - Cursor (2.4+): `.cursor/skills/<name>/SKILL.md` (also `.agents/skills`) — https://cursor.com/docs/skills
 *   Older Cursor only reads rules: `.cursor/rules/*.mdc` with `description` / `globs` / `alwaysApply`
 *   frontmatter — https://cursor.com/docs/rules (opt-in `cursor-rules` target below).
 * - OpenCode: `.opencode/skills/<name>/SKILL.md` (also `.claude/skills`, `.agents/skills`) — https://opencode.ai/docs/skills/
 * - Universal / Antigravity / Codex: `.agents/skills/<name>/SKILL.md`
 */
export const AGENT_TARGETS = {
  claude: {
    label: 'Claude Code',
    dir: '.claude/skills',
    format: 'skill',
    markers: ['.claude', 'CLAUDE.md'],
  },
  copilot: {
    label: 'GitHub Copilot',
    dir: '.github/skills',
    format: 'skill',
    markers: ['.github/copilot-instructions.md', '.github'],
  },
  cursor: {
    label: 'Cursor',
    dir: '.cursor/skills',
    format: 'skill',
    markers: ['.cursor', '.cursorrules'],
  },
  opencode: {
    label: 'OpenCode',
    dir: '.opencode/skills',
    format: 'skill',
    markers: ['.opencode', 'opencode.json', 'opencode.jsonc'],
  },
  agents: {
    label: 'Antigravity / Codex / Agent Skills',
    dir: '.agents/skills',
    format: 'skill',
    markers: ['.agents', '.agent'],
  },
  'cursor-rules': {
    label: 'Cursor rules (Cursor < 2.4 without Agent Skills)',
    dir: '.cursor/rules',
    format: 'cursor-rule',
    // Never auto-detected: only installed when asked for with --agents cursor-rules.
    markers: [],
  },
} as const satisfies Record<string, AgentTarget>;

export interface AgentTarget {
  label: string;
  /** Project-relative directory that holds the skills, POSIX separators. */
  dir: string;
  /** `skill`: `<dir>/<name>/SKILL.md` + supporting files; `cursor-rule`: `<dir>/<name>.mdc` + `<dir>/<name>/references/`. */
  format: 'skill' | 'cursor-rule';
  /** Project-relative files or directories whose presence means the agent is in use. */
  markers: readonly string[];
}

export type AgentId = keyof typeof AGENT_TARGETS;

export const AGENT_IDS = Object.keys(AGENT_TARGETS) as AgentId[];

/** Agents installed when none is given, detected or picked. */
export const DEFAULT_AGENTS: readonly AgentId[] = ['claude', 'copilot', 'cursor', 'opencode', 'agents'];

export function agentTarget(agent: AgentId): AgentTarget {
  return AGENT_TARGETS[agent];
}

export function isAgentId(value: string): value is AgentId {
  return Object.hasOwn(AGENT_TARGETS, value);
}

/** Parses a comma/space separated `--agents` list (`all` = the four default agents). Throws on unknown names. */
export function parseAgentList(list: string): AgentId[] {
  const names = list
    .split(/[\s,]+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0) throw new BayaanError('--agents needs at least one agent');
  const agents = new Set<AgentId>();
  for (const name of names) {
    if (name === 'all') DEFAULT_AGENTS.forEach((agent) => agents.add(agent));
    else if (isAgentId(name)) agents.add(name);
    else throw new BayaanError(`unknown agent "${name}" (expected ${[...AGENT_IDS, 'all'].join(', ')})`);
  }
  return AGENT_IDS.filter((agent) => agents.has(agent));
}

/** Agents whose project markers exist in `projectDir`, in table order. */
export function detectAgents(projectDir: string): AgentId[] {
  return AGENT_IDS.filter((agent) => agentTarget(agent).markers.some((marker) => existsSync(path.join(projectDir, marker))));
}

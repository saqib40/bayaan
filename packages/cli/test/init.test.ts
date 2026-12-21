import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_TARGETS,
  detectAgents,
  ensureGitignore,
  GITIGNORE_ENTRIES,
  initProject,
  parseAgentAnswer,
  parseAgentList,
  parseSkillMarkdown,
  resolveSkillsDir,
  skillToCursorRule,
  type InitResult,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoSkills = path.resolve(packageDir, '../../skills');

let project: string;

beforeEach(() => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  project = mkdtempSync(path.join(tmpRoot, 'init-'));
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

const touch = (rel: string, content = '') => {
  mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
  writeFileSync(path.join(project, rel), content);
};
const read = (rel: string) => readFileSync(path.join(project, rel), 'utf8');
const statusOf = (result: InitResult, rel: string) => result.files.find((file) => file.path === rel)?.status;
const init = (options: Parameters<typeof initProject>[0] = {}, deps: Parameters<typeof initProject>[1] = {}) =>
  initProject({ dir: project, ...options }, { skillsDir: repoSkills, ...deps });

describe('bayaan init: agent skill locations', () => {
  it.each([
    ['claude', '.claude/skills/bayaan-analyze/SKILL.md'],
    ['copilot', '.github/skills/bayaan-analyze/SKILL.md'],
    ['cursor', '.cursor/skills/bayaan-analyze/SKILL.md'],
    ['opencode', '.opencode/skills/bayaan-analyze/SKILL.md'],
    ['agents', '.agents/skills/bayaan-analyze/SKILL.md'],
    ['cursor-rules', '.cursor/rules/bayaan-analyze.mdc'],
  ])('installs %s skills at %s, with their references', async (agent, skillFile) => {
    const result = await init({ agents: agent });

    expect(result.agents.map((entry) => entry.id)).toEqual([agent]);
    expect(statusOf(result, skillFile)).toBe('created');
    const references = `${AGENT_TARGETS[agent as keyof typeof AGENT_TARGETS].dir}/bayaan-analyze/references/style-spec-template.md`;
    expect(read(references)).toBe(readFileSync(path.join(repoSkills, 'bayaan-analyze/references/style-spec-template.md'), 'utf8'));
    expect(new Set(result.files.map((file) => file.skill))).toEqual(new Set(result.skills));
  });

  it('copies SKILL.md byte-for-byte for skill-format agents', async () => {
    await init({ agents: 'claude,opencode' });

    const source = readFileSync(path.join(repoSkills, 'bayaan-workflow/SKILL.md'), 'utf8');
    expect(read('.claude/skills/bayaan-workflow/SKILL.md')).toBe(source);
    expect(read('.opencode/skills/bayaan-workflow/SKILL.md')).toBe(source);
  });

  it('rejects unknown agents and expands "all" to the default agents', () => {
    expect(() => parseAgentList('claude,vim')).toThrow(/unknown agent "vim"/);
    expect(parseAgentList('all')).toEqual(['claude', 'copilot', 'cursor', 'opencode', 'agents']);
    expect(parseAgentList('cursor-rules, claude')).toEqual(['claude', 'cursor-rules']);
  });
});

describe('bayaan init: agent selection', () => {
  it.each([
    ['CLAUDE.md', 'claude'],
    ['.claude/settings.json', 'claude'],
    ['.github/copilot-instructions.md', 'copilot'],
    ['.github/workflows/ci.yml', 'copilot'],
    ['.cursorrules', 'cursor'],
    ['.cursor/rules/x.mdc', 'cursor'],
    ['opencode.json', 'opencode'],
    ['.opencode/agent/a.md', 'opencode'],
    ['.agents/skills/x/SKILL.md', 'agents'],
    ['.agent/rules/x.md', 'agents'],
  ])('detects %s as %s', (marker, agent) => {
    touch(marker);
    expect(detectAgents(project)).toEqual([agent]);
  });

  it('installs only for detected agents without prompting', async () => {
    touch('CLAUDE.md');
    touch('.cursor/rules/style.mdc');
    const prompt = vi.fn();

    const result = await init({}, { interactive: true, prompt });

    expect(result).toMatchObject({ selection: 'detected', detected: ['claude', 'cursor'] });
    expect(result.agents.map((agent) => agent.id)).toEqual(['claude', 'cursor']);
    expect(prompt).not.toHaveBeenCalled();
    expect(existsSync(path.join(project, '.github'))).toBe(false);
  });

  it('prompts when nothing is detected in an interactive terminal', async () => {
    const prompt = vi.fn().mockResolvedValue(['copilot']);

    const result = await init({}, { interactive: true, prompt });

    expect(prompt).toHaveBeenCalledOnce();
    expect(result.selection).toBe('prompt');
    expect(result.agents.map((agent) => agent.id)).toEqual(['copilot']);
  });

  it('defaults to all default agents without prompting when --yes is given or the terminal is not interactive', async () => {
    const prompt = vi.fn();

    for (const [options, interactive, dir] of [[{ yes: true }, true, 'a'], [{}, false, 'b']] as const) {
      mkdirSync(path.join(project, dir));
      const result = await init({ ...options, dir: path.join(project, dir) }, { interactive, prompt });
      expect(result.selection).toBe('default');
      expect(result.agents.map((agent) => agent.id)).toEqual(['claude', 'copilot', 'cursor', 'opencode', 'agents']);
    }
    expect(prompt).not.toHaveBeenCalled();
  });

  it('parses prompt answers given as numbers or names, empty meaning all', () => {
    const choices = ['claude', 'copilot', 'cursor', 'opencode', 'agents'] as const;
    expect(parseAgentAnswer('3, 1', choices)).toEqual(['claude', 'cursor']);
    expect(parseAgentAnswer('opencode copilot', choices)).toEqual(['copilot', 'opencode']);
    expect(parseAgentAnswer('  ', choices)).toEqual([...choices]);
    expect(() => parseAgentAnswer('9', choices)).toThrow(/unknown choice "9"/);
  });
});

describe('bayaan init: idempotency', () => {
  it('reports every file unchanged on a second run', async () => {
    const first = await init({ agents: 'all' });
    const second = await init({ agents: 'all' });

    expect(first.summary.unchanged).toBe(0);
    expect(second.files.length).toBe(first.files.length);
    expect(second.files.every((file) => file.status === 'unchanged')).toBe(true);
    expect(second.gitignore.status).toBe('unchanged');
    expect(second.envExample?.status).toBe('unchanged');
    expect(second.summary).toEqual({ created: 0, updated: 0, unchanged: first.files.length + 2 });
  });

  it('restores a modified skill file and leaves user files in skill folders and elsewhere alone', async () => {
    await init({ agents: 'claude' });
    touch('.claude/skills/bayaan-workflow/SKILL.md', 'edited');
    touch('.claude/skills/bayaan-workflow/notes.md', 'mine');
    touch('.claude/skills/my-skill/SKILL.md', 'mine');

    const result = await init({ agents: 'claude' });

    expect(statusOf(result, '.claude/skills/bayaan-workflow/SKILL.md')).toBe('updated');
    expect(result.summary.updated).toBe(1);
    expect(read('.claude/skills/bayaan-workflow/SKILL.md')).toBe(readFileSync(path.join(repoSkills, 'bayaan-workflow/SKILL.md'), 'utf8'));
    expect(read('.claude/skills/bayaan-workflow/notes.md')).toBe('mine');
    expect(read('.claude/skills/my-skill/SKILL.md')).toBe('mine');
    expect(result.files.every((file) => file.path.startsWith('.claude/skills/bayaan-'))).toBe(true);
  });

  it('rejects a --dir that is not a directory', async () => {
    await expect(init({ dir: path.join(project, 'missing') })).rejects.toThrow(/is not a directory/);
  });

  it('refuses to write skills through a symlinked agent directory', async () => {
    const outside = path.join(project, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, path.join(project, '.claude'));

    await expect(init({ agents: 'claude' })).rejects.toThrow(/symbolic link/);
    expect(existsSync(path.join(outside, 'skills'))).toBe(false);
  });
});

describe('skillToCursorRule', () => {
  const skill = [
    '---',
    'name: bayaan-x',
    'description: Do x with `bayaan zoom`. Use when y.',
    '---',
    '',
    '# X',
    '',
    'Use `references/a.md` and see references/b.md, not .cursor/rules/bayaan-x/references/c.md.',
    '',
  ].join('\n');

  it('emits agent-requested rule frontmatter and points references at the installed copies', () => {
    const rule = skillToCursorRule(skill, 'bayaan-x');

    const { fields, body } = parseSkillMarkdown(rule);
    expect(fields).toEqual({ description: 'Do x with `bayaan zoom`. Use when y.', alwaysApply: 'false' });
    expect(rule).not.toMatch(/^name:|^globs:/m);
    expect(body).toContain('# X');
    expect(body).toContain('Use `.cursor/rules/bayaan-x/references/a.md` and see .cursor/rules/bayaan-x/references/b.md');
    expect(body).toContain('not .cursor/rules/bayaan-x/references/c.md.');
  });

  it('quotes descriptions that are not plain YAML scalars', () => {
    const rule = skillToCursorRule(skill.replace('Do x with', 'Note: do x with'), 'bayaan-x');

    expect(rule).toContain('description: "Note: do x with `bayaan zoom`. Use when y."');
  });
});

describe('ensureGitignore', () => {
  it('creates .gitignore with the bayaan entries and a reference-media note', async () => {
    const result = await ensureGitignore(path.join(project, '.gitignore'));

    expect(result).toEqual({ status: 'created', added: [...GITIGNORE_ENTRIES] });
    const lines = read('.gitignore').split('\n');
    expect(lines).toEqual(expect.arrayContaining(['.bayaan/reference/*/frames/', '.bayaan/zoom/', '.bayaan/diffs/', '.bayaan/renders/', 'public/audio/reference.*']));
    expect(lines.some((line) => /^#.*[Rr]eference videos/.test(line))).toBe(true);
  });

  it('appends only missing entries once and keeps existing content', async () => {
    touch('.gitignore', 'node_modules/\n.bayaan/zoom/');
    const file = path.join(project, '.gitignore');

    const first = await ensureGitignore(file);
    const afterFirst = read('.gitignore');
    const second = await ensureGitignore(file);

    expect(first.status).toBe('updated');
    expect(first.added).not.toContain('.bayaan/zoom/');
    expect(afterFirst.startsWith('node_modules/\n.bayaan/zoom/\n\n# bayaan')).toBe(true);
    expect(afterFirst.match(/^\.bayaan\/zoom\/$/gm)).toHaveLength(1);
    expect(second).toEqual({ status: 'unchanged', added: [] });
    expect(read('.gitignore')).toBe(afterFirst);
  });

  it('refuses to append to a symlinked .gitignore', async () => {
    const outside = path.join(project, 'outside.gitignore');
    writeFileSync(outside, 'node_modules/\n');
    symlinkSync(outside, path.join(project, '.gitignore'));

    await expect(ensureGitignore(path.join(project, '.gitignore'))).rejects.toThrow(/symbolic link/);
    expect(readFileSync(outside, 'utf8')).toBe('node_modules/\n');
  });

  it('matches the entries the `bayaan new` scaffold ignores', () => {
    const template = readFileSync(path.join(packageDir, 'templates/remotion/gitignore.tmpl'), 'utf8');
    const sharedLines = template
      .split(/\r?\n/)
      .filter((line) => line.startsWith('.bayaan/') || line.startsWith('public/audio/') || line.startsWith('.env'));

    expect([...GITIGNORE_ENTRIES].sort()).toEqual(sharedLines.sort());
  });
});

describe('resolveSkillsDir', () => {
  it('uses the repo-root skills/ in the monorepo and the packaged skills/ elsewhere', () => {
    expect(resolveSkillsDir(packageDir)).toBe(repoSkills);

    mkdirSync(path.join(project, 'bayaan', 'skills'), { recursive: true });
    expect(resolveSkillsDir(path.join(project, 'bayaan'))).toBe(path.join(project, 'bayaan', 'skills'));
    expect(() => resolveSkillsDir(project)).toThrow(/bundled skills not found/);
  });
});

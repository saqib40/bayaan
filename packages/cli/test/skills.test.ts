import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli.js';
import { AGENT_IDS, agentTarget } from '../src/init/agents.js';

const skillsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../skills');
const skillNames = readdirSync(skillsDir).filter((entry) => statSync(path.join(skillsDir, entry)).isDirectory());

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) return markdownFiles(file);
    return entry.endsWith('.md') ? [file] : [];
  });
}

/** Parses the `---` frontmatter of a SKILL.md, allowing only single-line `key: value` plain YAML scalars. */
function parseFrontmatter(source: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source.replace(/\r\n/g, '\n'));
  if (!match) throw new Error('missing --- frontmatter block at the top of the file');
  const fields: Record<string, string> = {};
  for (const line of (match[1] as string).split('\n')) {
    const field = /^([a-z][a-z-]*): (.+)$/.exec(line);
    if (!field) throw new Error(`unsupported frontmatter line: ${line}`);
    const [, key, value] = field as unknown as [string, string, string];
    // Plain YAML scalars may not contain ": " or " #", nor start with an indicator character.
    if (/: | #/.test(value) || /^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) {
      throw new Error(`frontmatter value for ${key} is not a valid plain YAML scalar: ${value}`);
    }
    fields[key] = value.trim();
  }
  return fields;
}

/** Inline code spans and fenced code blocks: where commands are written. */
function codeSnippets(markdown: string): string[] {
  const snippets: string[] = [];
  const withoutFences = markdown.replace(/```[^\n]*\n([\s\S]*?)```/g, (_block, body: string) => {
    snippets.push(...body.split('\n'));
    return '';
  });
  for (const span of withoutFences.matchAll(/`([^`\n]+)`/g)) snippets.push(span[1] as string);
  return snippets;
}

interface Invocation {
  command: string;
  flags: string[];
}

const program = createProgram();
const globalFlags = new Set(['--help', ...program.options.map((option) => option.long as string)]);
const commands = new Map<string, Command>();
const parentCommands: string[] = [];
for (const command of program.commands) {
  commands.set(command.name(), command);
  if (command.commands.length > 0) parentCommands.push(command.name());
  for (const sub of command.commands) commands.set(`${command.name()} ${sub.name()}`, sub);
}
const parentPattern = parentCommands.length > 0 ? `(?:(?:${parentCommands.join('|')}) )?` : '';
const invocationRegex = new RegExp(`(?:^|[\\s(])bayaan\\s+(${parentPattern}[a-z][a-z-]*)(.*)$`);

function bayaanInvocations(snippet: string): Invocation[] {
  const invocations: Invocation[] = [];
  for (const segment of snippet.replace(/\s#.*$/, '').split(/&&|\|\||;|\|/)) {
    const match = invocationRegex.exec(segment);
    if (!match) continue;
    invocations.push({ command: match[1] as string, flags: [...(match[2] as string).matchAll(/(?:^|\s)(--[a-z][a-z-]*)/g)].map((m) => m[1] as string) });
  }
  return invocations;
}
const flagsOf = (command: Command) => new Set([...globalFlags, ...command.options.map((option) => option.long as string)]);
const allFlags = new Set([...globalFlags, ...Array.from(commands.values()).flatMap((command) => command.options.map((option) => option.long as string))]);

describe('skills', () => {
  it('ships the v1 skill set', () => {
    expect(skillNames.sort()).toEqual(['bayaan-analyze', 'bayaan-brand-remap', 'bayaan-repair-loop', 'bayaan-story-edit', 'bayaan-workflow']);
  });

  describe.each(skillNames)('%s', (name) => {
    const dir = path.join(skillsDir, name);
    const source = readFileSync(path.join(dir, 'SKILL.md'), 'utf8');

    it('has frontmatter whose name matches the kebab-case folder and a description under 1024 chars', () => {
      const frontmatter = parseFrontmatter(source);
      expect(frontmatter.name).toBe(name);
      expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(name.length).toBeLessThanOrEqual(64);
      expect(frontmatter.description?.length ?? 0).toBeGreaterThan(0);
      expect((frontmatter.description as string).length).toBeLessThan(1024);
      expect(source.replace(/\r\n/g, '\n').split('\n---\n').slice(1).join('\n---\n').trim().length).toBeGreaterThan(0);
    });

    it('only references existing reference files', () => {
      for (const [, ref] of source.matchAll(/`(references\/[^`]+)`/g)) {
        expect(statSync(path.join(dir, ref as string)).isFile(), ref).toBe(true);
      }
    });

    it('only uses bayaan commands and flags that the CLI defines', () => {
      for (const file of markdownFiles(dir)) {
        const where = path.relative(skillsDir, file);
        for (const snippet of codeSnippets(readFileSync(file, 'utf8'))) {
          for (const { command, flags } of bayaanInvocations(snippet)) {
            const defined = commands.get(command);
            expect(defined, `${where}: unknown command "bayaan ${command}" in \`${snippet}\``).toBeDefined();
            const known = flagsOf(defined as Command);
            for (const flag of flags) expect(known.has(flag), `${where}: "bayaan ${command}" has no ${flag} (\`${snippet}\`)`).toBe(true);
          }
          for (const [, flag] of snippet.matchAll(/(?:^|\s)(--[a-z][a-z-]*)/g)) {
            expect(allFlags.has(flag as string), `${where}: no bayaan command defines ${flag} (\`${snippet}\`)`).toBe(true);
          }
        }
      }
    });
  });
});

describe('bayaanInvocations', () => {
  it('extracts commands and flags, ignoring skill names, paths, comments and chained commands', () => {
    expect(bayaanInvocations('bayaan zoom ref.mp4 --from 1 --to 2 # --nope && npm run --x')).toEqual([{ command: 'zoom', flags: ['--from', '--to'] }]);
    expect(bayaanInvocations('cd p && bayaan check --top 3')).toEqual([{ command: 'check', flags: ['--top'] }]);
    expect(bayaanInvocations('bayaan-repair-loop')).toEqual([]);
    expect(bayaanInvocations('.bayaan/zoom/1-2@30')).toEqual([]);
  });
});

const repoRoot = path.resolve(skillsDir, '..');
const docFiles = [
  'README.md',
  'CONTRIBUTING.md',
  'packages/cli/README.md',
  'packages/cli/templates/remotion/README.md.tmpl',
  ...markdownFiles(path.join(repoRoot, 'docs')).map((file) => path.relative(repoRoot, file)),
  'examples/README.md',
  ...readdirSync(path.join(repoRoot, 'examples'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `examples/${entry.name}/README.md`)
    .filter((file) => statSync(path.join(repoRoot, file), { throwIfNoEntry: false })?.isFile()),
].map((file) => file.split(path.sep).join('/'));

/** GitHub heading anchors: lowercase, punctuation dropped, spaces to hyphens. */
function headingAnchors(markdown: string): Set<string> {
  const headings = markdown.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6}\s+(.+)$/gm);
  return new Set([...headings].map(([, text]) => (text as string).toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-')));
}

/** Roadmap commands the docs may name before they exist. */
const plannedCommands = new Set(['make']);

describe('docs', () => {
  it('documents every leaf CLI command in docs/cli-reference.md', () => {
    const cliRef = readFileSync(path.join(repoRoot, 'docs/cli-reference.md'), 'utf8');
    for (const [name, cmd] of commands.entries()) {
      if (cmd.commands.length > 0) continue; // container command documented via subcommands
      expect(cliRef, `docs/cli-reference.md is missing a section for "bayaan ${name}"`).toContain(`## \`bayaan ${name}\``);
    }
  });

  it('lists each supported agent target and its installation directory in the README', () => {
    const rows = readFileSync(path.join(repoRoot, 'README.md'), 'utf8').split('\n').filter(line => line.startsWith('|'));
    for (const id of AGENT_IDS) {
      const row = rows.find(line => line.includes(`| \`${id}\``));
      expect(row, `Missing --agents ${id}`).toContain(`${agentTarget(id).dir}/`);
    }
  });

  it('parses the README shell examples, including required arguments, without running their actions', () => {
    const source = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const examples: Array<{ name: string; args: string[]; options: Record<string, unknown> }> = [];
    function stub(command: Command) {
      command.exitOverride().action(() => {
        examples.push({ name: command.name(), args: command.args, options: command.optsWithGlobals() });
      });
      command.commands.forEach(stub);
    }
    for (const [, block] of source.matchAll(/```bash\r?\n([\s\S]*?)```/g)) {
      for (const line of block!.split(/\r?\n/)) {
        if (!line.startsWith('bayaan ') || line === 'bayaan --version') continue;
        const cli = createProgram();
        stub(cli);
        expect(() => cli.parse(line.split(/\s+/).slice(1), { from: 'user' }), line).not.toThrow();
      }
    }
    // The prompt assumes "ref", and both quickstarts render to out/video.mp4.
    const example = (name: string) => examples.find(entry => entry.name === name);
    expect(example('start')).toMatchObject({ args: [expect.any(String), 'video'], options: { name: 'ref', install: true } });
    expect(example('new')).toMatchObject({
      args: ['video'], options: { blank: true, width: '1080', height: '1920', duration: '15', fps: '30' },
    });
    expect(example('inspect')?.args).toEqual(['out/video.mp4']);
    const [preview, apply] = examples.filter(entry => entry.name === 'roll');
    expect(preview?.options).toMatchObject({ fromFrame: 102, toFrame: 90, dryRun: true, json: true });
    expect(apply?.options.dryRun).toBeUndefined();
    expect(preview?.options).toEqual({ ...apply?.options, dryRun: true });
  });

  describe.each(docFiles)('%s', (file) => {
    const source = readFileSync(path.join(repoRoot, file), 'utf8');

    it('only uses bayaan commands and flags that the CLI defines', () => {
      for (const snippet of codeSnippets(source)) {
        for (const { command, flags } of bayaanInvocations(snippet)) {
          if (plannedCommands.has(command) && flags.length === 0) continue;
          const defined = commands.get(command);
          expect(defined, `${file}: unknown command "bayaan ${command}" in \`${snippet}\``).toBeDefined();
          const known = flagsOf(defined as Command);
          for (const flag of flags) expect(known.has(flag), `${file}: "bayaan ${command}" has no ${flag} (\`${snippet}\`)`).toBe(true);
        }
        if (file === 'docs/cli-reference.md') {
          for (const [, flag] of snippet.matchAll(/(?:^|[\s[])(--[a-z][a-z-]*)/g)) {
            expect(allFlags.has(flag as string), `${file}: no bayaan command defines ${flag} (\`${snippet}\`)`).toBe(true);
          }
        }
      }
    });

    it('has relative links that resolve to existing files and headings', () => {
      const prose = source.replace(/```[\s\S]*?```/g, '');
      for (const [, target] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/i.test(target as string)) continue;
        const [pathPart, anchor] = (target as string).split('#') as [string, string | undefined];
        const resolved = pathPart === '' ? path.join(repoRoot, file) : path.resolve(path.dirname(path.join(repoRoot, file)), decodeURI(pathPart));
        expect(statSync(resolved, { throwIfNoEntry: false }), `${file}: broken link ${target}`).toBeDefined();
        if (anchor !== undefined) {
          expect(headingAnchors(readFileSync(resolved, 'utf8')).has(anchor), `${file}: missing anchor ${target}`).toBe(true);
        }
      }
    });
  });
});

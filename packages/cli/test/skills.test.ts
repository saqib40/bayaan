import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli.js';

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
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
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

function bayaanInvocations(snippet: string): Invocation[] {
  const invocations: Invocation[] = [];
  for (const segment of snippet.replace(/\s#.*$/, '').split(/&&|\|\||;|\|/)) {
    const match = /(?:^|[\s(])bayaan\s+([a-z][a-z-]*)(.*)$/.exec(segment);
    if (!match) continue;
    invocations.push({ command: match[1] as string, flags: [...(match[2] as string).matchAll(/(?:^|\s)(--[a-z][a-z-]*)/g)].map((m) => m[1] as string) });
  }
  return invocations;
}

const program = createProgram();
const globalFlags = new Set(['--help', ...program.options.map((option) => option.long as string)]);
const commands = new Map<string, Command>(program.commands.map((command) => [command.name(), command]));
const flagsOf = (command: Command) => new Set([...globalFlags, ...command.options.map((option) => option.long as string)]);
const allFlags = new Set([...globalFlags, ...program.commands.flatMap((command) => command.options.map((option) => option.long as string))]);

describe('skills', () => {
  it('ships the v1 skill set', () => {
    expect(skillNames.sort()).toEqual(['bayaan-analyze', 'bayaan-brand-remap', 'bayaan-repair-loop', 'bayaan-workflow']);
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
      expect(source.slice(source.indexOf('\n---\n', 3) + 5).trim().length).toBeGreaterThan(0);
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

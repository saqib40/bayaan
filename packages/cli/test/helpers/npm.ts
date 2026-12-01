import { existsSync } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';

type NpmTool = 'npm' | 'npx';

/**
 * Locates npm's JavaScript entry (`npm-cli.js` / `npx-cli.js`) so tests can run it with `process.execPath`.
 * On Windows `npm`/`npx` are `.cmd` shims, which Node refuses to spawn without a shell (CVE-2024-27980).
 */
function npmScript(tool: NpmTool): string | undefined {
  const fromEnv = process.env.npm_execpath;
  const candidates = [
    fromEnv && path.basename(fromEnv) === 'npm-cli.js' ? path.dirname(fromEnv) : undefined,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin'),
  ];
  for (const dir of candidates) {
    const script = dir && path.join(dir, `${tool}-cli.js`);
    if (script && existsSync(script)) return script;
  }
  return undefined;
}

function run(tool: NpmTool, args: string[], cwd?: string) {
  const script = npmScript(tool);
  if (script) return execa(process.execPath, [script, ...args], { cwd, reject: false });
  return execa(tool, args, { cwd, reject: false, shell: process.platform === 'win32' });
}

/** Runs `npm <args>` without a shell; resolves (never rejects) with the result. */
export const runNpm = (args: string[], cwd?: string) => run('npm', args, cwd);
/** Runs `npx <args>` without a shell; resolves (never rejects) with the result. */
export const runNpx = (args: string[], cwd?: string) => run('npx', args, cwd);

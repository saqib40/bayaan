import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initResultSchema } from '../src/index.js';
import { runNpm } from './helpers/npm.js';

const slow = process.env.BAYAAN_SLOW_TESTS === '1';
const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(packageDir, '.test-tmp', 'init-pack');

// Packs the CLI, installs the tarball globally into a private prefix (needs registry access for dependencies)
// and runs the installed `bayaan init`, proving the skills ship in the package and resolve outside the repo.
describe.skipIf(!slow)('bayaan init from the packed tarball (BAYAAN_SLOW_TESTS=1)', () => {
  const prefix = path.join(workDir, 'prefix');
  const project = path.join(workDir, 'project');

  beforeAll(async () => {
    rmSync(workDir, { recursive: true, force: true });
    mkdirSync(project, { recursive: true });
    const pack = await runNpm(['pack', '--pack-destination', workDir], packageDir);
    if (pack.exitCode !== 0) throw new Error(`npm pack failed: ${pack.stderr}`);
    const tarball = readdirSync(workDir).find((entry) => entry.endsWith('.tgz'));
    if (!tarball) throw new Error('npm pack produced no tarball');
    const install = await runNpm(['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', path.join(workDir, tarball)]);
    if (install.exitCode !== 0) throw new Error(`npm install of the tarball failed: ${install.stderr}`);
  }, 300_000);

  afterAll(() => rmSync(workDir, { recursive: true, force: true }));

  it('installs every skill for the requested agents', async () => {
    // Runs the installed shim as a user would; Windows `.cmd` shims can only be spawned through a shell.
    const windows = process.platform === 'win32';
    const bin = windows ? path.join(prefix, 'bayaan.cmd') : path.join(prefix, 'bin', 'bayaan');
    const result = await execa(windows ? `"${bin}"` : bin, ['init', '--json', '--agents', 'claude,cursor-rules'], { cwd: project, reject: false, shell: windows });

    expect(result.exitCode, result.stderr).toBe(0);
    const parsed = initResultSchema.parse(JSON.parse(result.stdout));
    expect(parsed.skills).toEqual(readdirSync(path.resolve(packageDir, '../../skills')).sort());
    expect(readFileSync(path.join(project, '.claude/skills/bayaan-analyze/references/style-spec-template.md'), 'utf8')).toBe(
      readFileSync(path.resolve(packageDir, '../../skills/bayaan-analyze/references/style-spec-template.md'), 'utf8'),
    );
    expect(existsSync(path.join(project, '.cursor/rules/bayaan-workflow.mdc'))).toBe(true);
    expect(existsSync(path.join(packageDir, 'skills')), 'postpack removes the packed skills copy').toBe(false);
  });
});

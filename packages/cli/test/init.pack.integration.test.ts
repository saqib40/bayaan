import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initResultSchema } from '../src/index.js';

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
    await execa('npm', ['pack', '--pack-destination', workDir], { cwd: packageDir });
    const tarball = readdirSync(workDir).find((entry) => entry.endsWith('.tgz'));
    if (!tarball) throw new Error('npm pack produced no tarball');
    await execa('npm', ['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', path.join(workDir, tarball)]);
  }, 300_000);

  afterAll(() => rmSync(workDir, { recursive: true, force: true }));

  it('installs every skill for the requested agents', async () => {
    const bin = path.join(prefix, process.platform === 'win32' ? 'bayaan.cmd' : 'bin/bayaan');
    const result = await execa(bin, ['init', '--json', '--agents', 'claude,cursor-rules'], { cwd: project, reject: false });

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

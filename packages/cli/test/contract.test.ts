import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { CheckResult } from '../src/commands/check.js';
import type { DiffResult } from '../src/commands/diff.js';
import type { checkResultSchema, diffResultSchema } from '../src/diff/schemas.js';
import { buildContract, compareContracts, formatChanges, type ChangeKind, type CliContract } from './__contract__/contract.js';

const SNAPSHOT_NAME = 'test/__contract__/cli-contract.json';
const SNAPSHOT = fileURLToPath(new URL('./__contract__/cli-contract.json', import.meta.url));
const UPDATE = process.env.BAYAAN_CONTRACT_UPDATE === '1';

describe('CLI contract (backward compatibility)', () => {
  it('matches the committed contract snapshot', async () => {
    const current = buildContract();
    if (UPDATE) {
      await writeFile(SNAPSHOT, `${JSON.stringify(current, null, 2)}\n`);
      return;
    }
    const committed = JSON.parse(await readFile(SNAPSHOT, 'utf8')) as CliContract;
    const changes = compareContracts(committed, current);
    if (changes.length > 0) expect.fail(formatChanges(changes, SNAPSHOT_NAME));
    expect(current, `${SNAPSHOT_NAME} is out of date; run \`npm run contract:update\``).toEqual(committed);
  });

  it('describes the diff and check --json results with zod schemas matching their TypeScript types', () => {
    expectTypeOf<z.output<typeof diffResultSchema>>().toEqualTypeOf<DiffResult>();
    expectTypeOf<z.output<typeof checkResultSchema>>().branded.toEqualTypeOf<CheckResult>();
  });
});

describe('contract change classification', () => {
  const base = buildContract();
  const command = (contract: CliContract, name: string) => contract.commands.find((entry) => entry.name === name)!;
  const option = (contract: CliContract, name: string, long: string) => command(contract, name).options.find((entry) => entry.long === long)!;
  const doctorSchema = (contract: CliContract) => command(contract, 'doctor').jsonResult as { properties: Record<string, unknown>; required: string[] };

  const cases: [string, (after: CliContract, before: CliContract) => void, ChangeKind, RegExp][] = [
    ['removed command', (c) => c.commands.splice(c.commands.indexOf(command(c, 'check')), 1), 'breaking', /bayaan check: removed command/],
    ['added command', (c) => c.commands.push({ ...command(c, 'doctor'), name: 'extra' }), 'additive', /bayaan extra: added command/],
    ['removed flag', (c) => command(c, 'zoom').options.splice(2, 1), 'breaking', /bayaan zoom --fps: removed option/],
    ['changed default', (c) => (option(c, 'analyze', '--fps').default = '8'), 'breaking', /default "4" → "8"/],
    ['flag made required', (c) => (option(c, 'zoom', '--out').mandatory = true), 'breaking', /option became required/],
    ['added optional flag', (c) => command(c, 'zoom').options.push({ ...option(c, 'zoom', '--out'), long: '--extra' }), 'additive', /--extra: added option/],
    ['changed exit code', (c) => (c.exitCodes.DriftAboveThreshold = 4), 'breaking', /exit code 3 → 4/],
    ['removed JSON field', (c) => delete doctorSchema(c).properties.ok, 'breaking', /properties\.ok: removed JSON field/],
    ['field no longer always present', (c) => doctorSchema(c).required.splice(0, 1), 'breaking', /no longer always present/],
    [
      'existing JSON field required-ified',
      (_c, before) => {
        const schema = doctorSchema(before);
        schema.required = schema.required.filter((field) => field !== 'ok');
      },
      'breaking',
      /existing field "ok" became required/,
    ],
    ['added JSON field', (c) => (doctorSchema(c).properties.extra = { type: 'string' }), 'additive', /properties\.extra: added JSON field/],
    ['description change', (c) => (command(c, 'zoom').description = 'Zoom.'), 'docs', /bayaan zoom: description changed/],
  ];

  it.each(cases)('%s', (_name, mutate, kind, detail) => {
    const before = structuredClone(base);
    const after = structuredClone(base);
    mutate(after, before);
    const changes = compareContracts(before, after);
    const message = changes.map((change) => `${change.kind} ${change.path}: ${change.detail}`).join('\n');
    expect(changes.some((change) => change.kind === kind && detail.test(`${change.path}: ${change.detail}`)), message).toBe(true);
    expect(formatChanges(changes, SNAPSHOT_NAME)).toContain(kind === 'breaking' ? 'MAJOR' : 'npm run contract:update');
  });
});

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { generate } from './fixtures.mjs';
import { replay } from './replay.mjs';
import { compare, markdown, summarize } from './report.mjs';

const { values } = parseArgs({ options: {
  base: { type: 'string' },
  candidate: { type: 'string', default: '.' },
  repeat: { type: 'string', default: '1' },
  out: { type: 'string', default: '.test-tmp/evaluation' },
} });
const repeat = Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new Error('--repeat must be 1–20');

function evaluate(root) {
  const fixtures = generate(root);
  const arms = values.base ? ['base', 'candidate'] : ['candidate'];
  const runs = { base: [], candidate: [] };
  const cli = arm => path.resolve(values[arm], 'packages/cli/dist/cli.js');
  // Use the same generated inputs, different fresh output directories, and one
  // evaluator. Warm both builds and alternate execution order for perf runs.
  for (let i = repeat > 1 ? -1 : 0; i < repeat; i++) {
    for (const arm of i % 2 ? arms.toReversed() : arms) {
      const result = replay(cli(arm), path.join(root, `${arm}-${i}`), fixtures);
      if (i >= 0) runs[arm].push(result);
    }
  }
  const candidate = summarize(runs.candidate);
  const base = values.base ? summarize(runs.base) : undefined;
  const revisions = Object.fromEntries(arms.map(arm => [
    arm, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: values[arm], encoding: 'utf8' }).trim(),
  ]));
  return { protocol: 1, node: process.version, revisions, base, candidate, ...compare(candidate, base) };
}

mkdirSync(values.out, { recursive: true });
const root = mkdtempSync(path.join(tmpdir(), 'bayaan-replay-'));
let report, summary;
try {
  report = evaluate(root);
  summary = markdown(report);
} catch (error) {
  console.error(error);
  report = { protocol: 1, passed: false, error: error.message };
  summary = '## Editing evaluation incomplete\n\nSee the evaluation log and report. No improvement can be inferred.\n';
} finally {
  rmSync(root, { recursive: true, force: true });
}
writeFileSync(path.join(values.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
if (!report.passed) process.exitCode = 1;

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, markdown, summarize } from './report.mjs';

const run = (passed, ms = 10, required = true) => ({
  cases: [{ id: 'repair', required, passed }],
  calls: [{ command: 'patch', ms, jsonBytes: 123 }],
});

test('a regression blocks the candidate; an unchanged failure is not a pass', () => {
  const good = summarize([run(true)]);
  const bad = summarize([run(false)]);
  const result = compare(bad, good);
  assert.equal(result.passed, false);
  assert.equal(result.changes[0].change, 'regressed');
  assert.match(markdown({ ...result, candidate: bad, base: good }), /required checks failed/);
  assert.equal(compare(bad, bad).passed, false);
  assert.equal(compare(good, bad).changes[0].change, 'fixed');
  assert.equal(compare(good, good).changes[0].change, 'unchanged');
  assert.equal(compare(good).changes[0].change, 'not compared');
});

test('reports new capabilities separately and never passes an unsupported required case', () => {
  const base = summarize([run(false)]);
  base.cases[0].evidence = { unsupported: true };
  const candidate = summarize([run(true)]);
  const result = compare(candidate, base);
  assert.match(markdown({ ...result, candidate, base }), /unsupported \| pass \| added/);
  assert.equal(compare(base, candidate).passed, false);
  assert.equal(compare(base, base).passed, false);
});

test('observation misses and wall time noise are advisory', () => {
  const base = summarize([run(true, 1, false)]);
  const candidate = summarize([run(false, 80, false), run(false, 70, false), run(false, 500, false)]);
  assert.deepEqual(candidate.cliMs, { median: 80, min: 70, max: 500 });
  assert.equal(compare(candidate, base).passed, true);
  assert.equal(compare(candidate, base).changes[0].change, 'regressed');
});

test('different policies, missing results and unstable evidence cannot pass', () => {
  assert.throws(() => summarize([{ cases: [] }]), /Missing/);
  assert.throws(() => summarize([run(true), run(false)]), /Non-repeatable/);
  assert.throws(() => compare(summarize([run(true)]), summarize([run(false, 1, false)])), /Incompatible/);
});

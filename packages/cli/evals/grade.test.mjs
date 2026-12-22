import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { generate } from './fixtures.mjs';
import { grade } from './grade.mjs';

test('independent grader distinguishes target edits from plausible incorrect renders', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'bayaan-controls-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { inputs, controls } = generate(root);
  for (const [task, dir, name, firstMismatch] of [
    ['typography', controls, 'up', null],
    ['typography', controls, 'late', 2],
    ['montage', inputs, 'montage', null],
    ['montage', controls, 'swapped', 0],
    ['montage', controls, 'shifted', 90],
    ['repair', inputs, 'repair', null],
    ['repair', controls, 'delayed', 121],
  ]) {
    const result = grade(task, path.join(dir, `${name}.mp4`), inputs);
    assert.equal(result.firstMismatch, firstMismatch, name);
    assert.equal(result.passed, firstMismatch === null, name);
  }
  const short = grade('repair', path.join(controls, 'short.mp4'));
  assert.equal(short.passed, false);
  assert.equal(short.reason, 'format or duration');
  assert.throws(() => grade('other', ''), /Unknown task/);
});

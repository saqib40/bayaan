import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { generate } from './fixtures.mjs';
import { grade } from './grade.mjs';

const [, , action, task, render, inputs] = process.argv;
if (action === 'generate') {
  mkdirSync('.test-tmp', { recursive: true });
  const root = mkdtempSync(path.resolve('.test-tmp', 'tasks-'));
  console.log(JSON.stringify(generate(root), null, 2));
} else if (action === 'grade' && task && render && (task !== 'montage' || inputs)) {
  const result = grade(task, path.resolve(render), inputs);
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
} else {
  throw new Error('Expected generate or grade <typography|montage|repair> <render.mp4> [montage-inputs-dir]');
}

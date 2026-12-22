function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
  return { median, min: sorted[0], max: sorted.at(-1) };
}

export function summarize(runs) {
  const { cases } = runs[0];
  if (!cases.length || new Set(cases.map(c => c.id)).size !== cases.length) {
    throw new Error('Missing or duplicate evaluation cases');
  }
  if (runs.some(run => JSON.stringify(run.cases) !== JSON.stringify(cases))) {
    throw new Error('Non-repeatable case evidence; comparison is inconclusive');
  }
  return {
    cases,
    calls: runs.map(run => run.calls),
    cliMs: distribution(runs.map(run => run.calls.reduce((sum, c) => sum + c.ms, 0))),
    jsonBytes: distribution(runs.map(run => run.calls.reduce((sum, c) => sum + c.jsonBytes, 0))),
  };
}

export function compare(candidate, base) {
  const ids = side => side.cases.map(({ id, required }) => [id, required]);
  if (base && JSON.stringify(ids(candidate)) !== JSON.stringify(ids(base))) {
    throw new Error('Incompatible case sets; comparison is inconclusive');
  }
  const changes = candidate.cases.map(({ id, required, passed }, i) => {
    const before = base?.cases[i].passed;
    const change = !base ? 'not compared' : passed === before ? 'unchanged' : passed ? 'fixed' : 'regressed';
    return { id, required, before, passed, change };
  });
  return { passed: changes.every(c => !c.required || c.passed), changes };
}

export function markdown({ candidate, base, changes, passed }) {
  const label = value => value === undefined ? '—' : value ? 'pass' : 'miss';
  const lines = [
    `## Editing evaluation: ${passed ? 'required checks passed' : 'required checks failed'}`,
    '', '| Case | Policy | Base | Candidate | Change |', '|---|---|---|---|---|',
    ...changes.map(c => `| ${c.id} | ${c.required ? 'required' : 'observe'} | ${label(c.before)} | ${label(c.passed)} | ${c.change} |`),
    '',
  ];
  for (const { id, passed, evidence } of candidate.cases) {
    if (!passed) {
      const details = JSON.stringify(evidence ?? 'unavailable').replace(/[<>`]/g, '').slice(0, 240);
      lines.push(`- ${id}: \`${details}\``);
    }
  }
  lines.push('', `Advisory observations (${candidate.calls.length} measured replay(s) per build):`);
  for (const [name, side] of [['Base', base], ['Candidate', candidate]]) {
    if (!side) continue;
    const { cliMs, jsonBytes } = side;
    lines.push(`- ${name}: median CLI time ${cliMs.median} ms (range ${cliMs.min}–${cliMs.max}); median JSON ${jsonBytes.median} bytes.`);
  }
  lines.push('', 'Scripted replays only. No evidence about agent completion rate or creative quality.', '');
  return lines.join('\n');
}

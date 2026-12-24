import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { grade } from './grade.mjs';
import { binaries, measureRemux } from './media.mjs';
import { replayMultiEngine } from './multi-engine.mjs';
import { replayRipple, replayRoll } from './ripple.mjs';

const OPTIONAL_BASE_COMMANDS = new Set(['timeline', 'grade', 'composite', 'export', 'cutout', 'vfx', 'route']);

// Execute the public CLI as an agent would. Exit 3 is a measurement, not a process failure.
export function replay(cli, cwd, { inputs, controls }) {
  mkdirSync(cwd);
  const cases = [];
  const calls = [];
  const input = name => path.join(inputs, `${name}.mp4`);
  const control = name => path.join(controls, `${name}.mp4`);

  function run(command, ...args) {
    const start = performance.now();
    const result = spawnSync(process.execPath, [cli, command, ...args, '--json'], {
      cwd, env: { ...process.env, ...binaries }, encoding: 'utf8', timeout: 30_000,
    });
    const ms = Math.round(performance.now() - start);
    if (result.error) throw result.error;
    // Only recognize exact legacy Commander "unknown command" errors when comparing against an older base.
    // Invalid options and failures inside an existing command must still abort the run.
    const errText = result.stderr.trim();
    const unknownCmdPattern = (name) =>
      new RegExp(`^error: unknown command '${name}'(?:\\r?\\n\\(Did you mean .+\\?\\))?$`);
    const isUnknownLegacy = OPTIONAL_BASE_COMMANDS.has(command) && result.status === 1 && result.stdout === '' && (
      unknownCmdPattern(command).test(errText) ||
      (command === 'timeline' && args[0] === 'roll' && unknownCmdPattern('roll').test(errText))
    );
    if (isUnknownLegacy) {
      calls.push({ command, ms, jsonBytes: 0 });
      return null;
    }
    const drift = ['check', 'diff'].includes(command) && result.status === 3;
    if (result.status !== 0 && !drift) {
      throw new Error(`${command} exited ${result.status}: ${(result.stderr || result.stdout).slice(0, 500)}`);
    }
    const data = JSON.parse(result.stdout);
    if (!data.ok || (['check', 'diff'].includes(command) && data.drift !== drift)) {
      throw new Error(`Inconsistent ${command} result and exit code`);
    }
    const normalized = result.stdout.replaceAll(JSON.stringify(cwd).slice(1, -1), '<project>')
      .replace(/"elapsedMs": [\d.]+/g, '"elapsedMs": 0');
    calls.push({ command, ms, jsonBytes: Buffer.byteLength(normalized) });
    return data;
  }

  function record(id, passed, evidence, required = true) {
    cases.push({ id, required, passed: passed === true, evidence });
  }

  const analyzed = run('analyze', input('montage'), '--name', 'ref');
  const { cuts } = JSON.parse(readFileSync(path.join(cwd, analyzed.files.scenes), 'utf8'));
  const frames = cuts.map(cut => Math.round(cut.time * 30));
  record('montage/cuts', frames.length === 2 && frames[0] === 90 && frames[1] === 180, { frames });
  const scaffold = run('new', 'project', '--from-ref', 'ref');
  const { fps, durationInFrames } = scaffold.composition;
  record('montage/scaffold', fps === 30 && durationInFrames === 300 && scaffold.counts.scenes === 3,
    { fps, durationInFrames, scenes: scaffold.counts.scenes });

  const shifted = run('check', '--ref', input('montage'), '--render', control('shifted'));
  const top = shifted.top[0];
  record('montage/localize', top?.from <= 3 && top?.to >= 3.4, { from: top?.from, to: top?.to });
  // The second cut stays fixed. Require both pairs so an empty list cannot pass the clean control.
  function matchesMontage(cuts, firstRender, firstOffset) {
    const [first, second] = cuts;
    return cuts.length === 2 &&
      first.status === 'matched' && first.ref === 3 && first.render === firstRender && first.offset === firstOffset &&
      second.status === 'matched' && second.ref === 6 && second.render === 6 && second.offset === 0;
  }
  record('montage/diagnose-12-frame-delay',
    shifted.drift && matchesMontage(shifted.cuts, 3.4, 0.4) && top?.hints[0]?.kind === 'cut',
    { cuts: shifted.cuts, drift: shifted.drift, firstHint: top?.hints[0]?.kind ?? null });
  const aligned = run('check', '--ref', input('montage'), '--render', input('montage'));
  record('montage/aligned-cuts', !aligned.drift && matchesMontage(aligned.cuts, 3, 0),
    { cuts: aligned.cuts, drift: aligned.drift });

  const clean = run('check', '--ref', input('typography'), '--render', control('up'));
  record('typography/accept-new-copy', !clean.drift, { drift: clean.drift });
  const diff = file => run('diff', '--ref', input('repair'), '--render', file, '--from', '3.5', '--to', '5.5');
  const broken = diff(control('delayed'));
  const motion = broken.hints.filter(h => h.kind === 'motion').map(({ from, to }) => ({ from, to }));
  record('repair/motion-hint', motion.some(h => h.from < 4.4 && h.to > 4), { motion });

  // Patch only the affected frames. Verify the decoded result (including both unchanged
  // holds) even if the CLI reports frameCountMatch and the subsequent diff passes.
  const out = path.join(cwd, 'repaired.mp4');
  run('patch', '--video', control('delayed'), '--patch-video', control('patch'),
    '--frames', '120-161', '--out', out);
  const decoded = grade('repair', out);
  record('repair/decoded-output', decoded.passed, decoded);
  const repaired = diff(out);
  record('repair/no-false-alarm', !repaired.drift, { drift: repaired.drift });

  const mastered = path.join(cwd, 'mastered.mp4');
  run('remux-audio', '--video', out, '--audio', path.join(controls, 'pulses.wav'),
    '--out', mastered, '--loudnorm', '-14', '--true-peak', '-1');
  const { videoUnchanged, duration, peak, lufs } = measureRemux(out, mastered);
  record('audio/preserve-video', videoUnchanged, { videoUnchanged });
  record('audio/full-length', Math.abs(duration - 10) < 0.05 && Number.isFinite(lufs), { duration, lufs });
  record('audio/encoded-loudness', Math.abs(lufs + 14) <= 1.5, { lufs, target: -14 });
  record('audio/encoded-peak', Number.isFinite(peak) && peak <= -1, { peak, target: -1 });
  replayRipple(path.join(cwd, 'project'), path.join(controls, 'pulses.wav'), run, record);
  replayRoll(cwd, path.join(controls, 'pulses.wav'), input('montage'), control('shifted'), run, record);
  replayMultiEngine(cwd, input('montage'), run, record);
  return { cases, calls };
}

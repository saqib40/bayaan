import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import {
  analyzeVideo,
  checkVideo,
  createOutput,
  diffRange,
  resolveFfmpeg,
} from '../dist/index.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(packageDir, '..', '..');
const workDir = path.join(packageDir, '.test-tmp', 'phase2-calibration');
const silent = createOutput({}, { stdout: { write: () => true }, stderr: { write: () => true } });

const argv = process.argv.slice(2);
const jsonMode = argv.includes('--json');
const quickMode = argv.includes('--quick');
const corpusArgIdx = argv.indexOf('--corpus');
const corpusDir = path.resolve(
  process.cwd(),
  corpusArgIdx >= 0 && argv[corpusArgIdx + 1]
    ? argv[corpusArgIdx + 1]
    : path.resolve(repoRoot, '..', 'nayaab-ads'),
);

const PAIRS = [
  {
    id: 'rip',
    kind: 'footage-heavy',
    status: 'clean-1:1',
    ref: 'chayoos/let it rip.mp4',
    render: 'chayoos/remotion-video/out/chayoos-let-it-rip.mp4',
    shiftAt: 6.0,
    freezeAt: 6.0,
  },
  {
    id: 'droste',
    kind: 'footage-heavy',
    status: 'clean-1:1',
    ref: 'chayoos-2/Un revelado de hace un par de meses caminando por el centro con @juanjo.arguello Me lleve el trí.mp4',
    render: 'chayoos-2/chaayos-droste-recreation.mp4',
    shiftAt: 5.0,
    freezeAt: 5.0,
  },
  {
    id: 'kerala',
    kind: 'collage',
    status: 'clean-1:1',
    ref: 'kerala/demo.mp4',
    render: 'kerala/out/kerala.mp4',
    shiftAt: 10.0,
    freezeAt: 10.0,
  },
  {
    id: 'nayaab-brand-launch',
    kind: 'motion-graphics',
    status: 'unrepaired-source',
    ref: 'nayaab-ad-2/vidssave.com Livingbridge Brand Launch _ Buff Motion 1080P.mp4',
    render: 'nayaab-ad-2/out/nayaab-brand-launch.mp4',
    shiftAt: 14.0,
    freezeAt: 20.0,
  },
  {
    id: 'parisian-love',
    kind: 'ui-storytelling',
    status: 'improvised-structure',
    ref: 'nayaab-ad-3/Parisian Love 720P.mp4',
    render: 'nayaab-ad-3/out/nayaab-ad-16x9.mp4',
    shiftAt: null,
    freezeAt: null,
  },
  {
    id: 'that-ad',
    kind: 'mixed-length',
    status: 'non-1:1',
    ref: 'that ad/assets/Video by arenavitch [Deoxqywgcej].mp4',
    render: 'that ad/nayaab_bangalore_ad.mp4',
    shiftAt: null,
    freezeAt: null,
  },
];

const round3 = (n) => Math.round(n * 1000) / 1000;
const round1 = (n) => Math.round(n * 10) / 10;

async function timed(fn) {
  const start = performance.now();
  const value = await fn();
  return { value, ms: round1(performance.now() - start) };
}

async function makeShiftVariant(ffmpegPath, src, dst, atSeconds, delaySeconds) {
  // Delay everything from `atSeconds` onward by cloning the frame at `atSeconds` for `delaySeconds`.
  const filter = [
    `[0:v]split[x][y]`,
    `[x]trim=0:${atSeconds},setpts=PTS-STARTPTS[a]`,
    `[y]trim=start=${atSeconds},setpts=PTS-STARTPTS,tpad=start_duration=${delaySeconds}:start_mode=clone[b]`,
    `[a][b]concat=n=2:v=1:a=0,format=yuv420p[v]`,
  ].join(';');
  await execa(ffmpegPath, ['-v', 'error', '-y', '-i', src, '-filter_complex', filter, '-map', '[v]', '-c:v', 'mpeg4', '-q:v', '3', dst]);
}

async function makeFreezeVariant(ffmpegPath, src, dst, atSeconds, freezeDuration = 1.0) {
  // Freeze at `atSeconds` for `freezeDuration` seconds, then resume the normal timeline.
  const endFreeze = atSeconds + freezeDuration;
  const filter = [
    `[0:v]split=3[pre][hold][post]`,
    `[pre]trim=0:${atSeconds},setpts=PTS-STARTPTS[a]`,
    `[hold]trim=start=${atSeconds}:duration=0.05,setpts=PTS-STARTPTS,loop=loop=60:size=1:start=0,setpts=N/30/TB,trim=duration=${freezeDuration}[b]`,
    `[post]trim=start=${endFreeze},setpts=PTS-STARTPTS[c]`,
    `[a][b][c]concat=n=3:v=1:a=0,format=yuv420p[v]`,
  ].join(';');
  await execa(ffmpegPath, ['-v', 'error', '-y', '-i', src, '-filter_complex', filter, '-map', '[v]', '-c:v', 'mpeg4', '-q:v', '3', dst]);
}

function summarizeCheck(check) {
  const matched = check.cuts.filter((c) => c.status === 'matched');
  const missing = check.cuts.filter((c) => c.status === 'missing').length;
  const extra = check.cuts.filter((c) => c.status === 'extra').length;
  const offsets = matched.map((c) => Math.abs(c.offset ?? 0));
  const maeOffset = offsets.length > 0 ? round3(offsets.reduce((a, b) => a + b, 0) / offsets.length) : null;
  const maxOffset = offsets.length > 0 ? round3(Math.max(...offsets)) : null;
  const maxWindow = check.windows.length > 0 ? Math.max(...check.windows.map((w) => w.score)) : check.score;
  return {
    drift: check.drift,
    wholeScore: check.overall.score,
    score: check.score,
    maxWindow: round3(maxWindow),
    windowsOver35: check.windows.filter((w) => w.score > 0.35).length,
    windowsTotal: check.windows.length,
    top1: check.top[0]
      ? { from: check.top[0].from, to: check.top[0].to, score: check.top[0].score, main: check.top[0].main }
      : null,
    cuts: { matched: matched.length, missing, extra, maeOffset, maxOffset },
  };
}

function overlaps(w, from, to) {
  return w !== null && w.from < to && from < w.to;
}

function thresholdSweep(cleanRows, faultRows, thresholds = [0.25, 0.3, 0.35, 0.4, 0.45]) {
  return thresholds.map((t) => {
    const fp = cleanRows.filter((r) => r.maxWindow > t).length;
    const tp = faultRows.filter((r) => r.maxWindow > t).length;
    const fn = faultRows.length - tp;
    const tn = cleanRows.length - fp;
    return {
      threshold: t,
      cleanPass: `${tn}/${cleanRows.length}`,
      faultCatch: `${tp}/${faultRows.length}`,
      falsePositives: fp,
      falseNegatives: fn,
    };
  });
}

function formatMarkdown(report) {
  const lines = [];
  lines.push('# Bayaan Phase 2 Real-Corpus Calibration Report');
  lines.push('');
  lines.push(`- Corpus: \`${report.corpusDir}\``);
  lines.push(`- Pairs evaluated: ${report.pairs.length}`);
  lines.push('');
  lines.push('## 1. Clean Real Pairs (`analyze` + `check`)');
  lines.push('');
  lines.push(
    '| Pair | Status | Kind | Duration | analyze (ms) | check (ms) | Whole | Max Win | >0.35 | Cuts (M/Miss/Ext) | Cut MAE (s) | Top-1 Window (main) | Beats / BPM |',
  );
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---|---|');
  for (const p of report.pairs) {
    const c = p.clean;
    const cuts = `${c.cuts.matched}/${c.cuts.missing}/${c.cuts.extra}`;
    const top1 = c.top1 ? `${c.top1.from}-${c.top1.to}s (${c.top1.score} ${c.top1.main})` : '—';
    const beats = `${p.analyze.beatsCount} (${p.analyze.bpm ?? 'n/a'} bpm)`;
    lines.push(
      `| ${p.id} | ${p.status} | ${p.kind} | ${p.analyze.duration}s | ${p.analyze.ms} | ${p.cleanMs} | ${c.wholeScore} | ${c.maxWindow} | ${c.windowsOver35}/${c.windowsTotal} | ${cuts} | ${c.cuts.maeOffset ?? '—'} | ${top1} | ${beats} |`,
    );
  }

  if (report.perturbations.length > 0) {
    lines.push('');
    lines.push('## 2. Injected Fault Perturbations on Real Renders');
    lines.push('');
    lines.push('| Pair | Fault | `check` ms | Max Win | Drift (>0.35) | Top-1 Window (main) | Localized? | `diff` local score |');
    lines.push('|---|---|---:|---:|---|---|---|---:|');
    for (const f of report.perturbations) {
      const top1 = f.summary.top1 ? `${f.summary.top1.from}-${f.summary.top1.to}s (${f.summary.top1.score} ${f.summary.top1.main})` : '—';
      lines.push(
        `| ${f.pairId} | ${f.fault} | ${f.ms} | ${f.summary.maxWindow} | ${f.summary.drift ? 'DRIFT' : 'ok'} | ${top1} | ${f.localized ? 'yes' : 'no'} | ${f.diffScore ?? '—'} |`,
      );
    }

    lines.push('');
    lines.push('## 3. Threshold Sensitivity Sweep (`check` max window, 1:1 clean vs injected faults)');
    lines.push('');
    lines.push('| Threshold | Clean Pass | Fault Catch | False Positives | False Negatives |');
    lines.push('|---:|---|---|---:|---:|');
    for (const row of report.sweep) {
      lines.push(`| ${row.threshold} | ${row.cleanPass} | ${row.faultCatch} | ${row.falsePositives} | ${row.falseNegatives} |`);
    }
  }
  return lines.join('\n');
}

async function main() {
  if (!existsSync(corpusDir)) {
    console.error(`Corpus directory not found: ${corpusDir}`);
    process.exit(1);
  }
  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });

  const bundledResolve = { env: {}, findOnPath: () => undefined };
  const ffmpeg = await resolveFfmpeg(bundledResolve);

  const available = PAIRS.filter((p) => {
    const ok = existsSync(path.join(corpusDir, p.ref)) && existsSync(path.join(corpusDir, p.render));
    return ok;
  });

  if (available.length === 0) {
    console.error(`No matching reference/render pairs found under ${corpusDir}`);
    process.exit(1);
  }

  const pairResults = [];
  const perturbations = [];

  for (const pair of available) {
    const pairDir = path.join(workDir, pair.id);
    await mkdir(pairDir, { recursive: true });
    const refPath = path.join(corpusDir, pair.ref);
    const renderPath = path.join(corpusDir, pair.render);
    const deps = { cwd: pairDir, resolve: bundledResolve };

    const analyzed = await timed(() => analyzeVideo(refPath, { name: pair.id, fps: 4 }, deps));
    const scenes = JSON.parse(
      await readFile(path.join(pairDir, '.bayaan', 'reference', pair.id, 'scenes.json'), 'utf8'),
    );
    const beats = JSON.parse(
      await readFile(path.join(pairDir, '.bayaan', 'reference', pair.id, 'beats.json'), 'utf8'),
    );

    const checked = await timed(() => checkVideo({ ref: pair.id, render: renderPath }, silent, deps));
    const cleanSummary = summarizeCheck(checked.value);

    pairResults.push({
      id: pair.id,
      status: pair.status,
      kind: pair.kind,
      analyze: {
        ms: analyzed.ms,
        duration: round3(analyzed.value.meta.duration),
        scenesCount: scenes.scenes.length,
        cutsCount: scenes.cuts.length,
        beatsCount: beats.beats.length,
        bpm: beats.bpm,
      },
      cleanMs: checked.ms,
      clean: cleanSummary,
    });

    if (quickMode || pair.shiftAt === null) continue;

    // 1. Shift +0.40s
    const shift400Path = path.join(pairDir, 'shift-400ms.mp4');
    await makeShiftVariant(ffmpeg.path, renderPath, shift400Path, pair.shiftAt, 0.4);
    const shift400Check = await timed(() => checkVideo({ ref: pair.id, render: shift400Path }, silent, deps));
    const shift400Summary = summarizeCheck(shift400Check.value);
    const shiftDiff = await diffRange(
      { from: String(pair.shiftAt), to: String(pair.shiftAt + 2), ref: pair.id, render: shift400Path },
      silent,
      deps,
    );
    perturbations.push({
      pairId: pair.id,
      pairStatus: pair.status,
      fault: `shift +0.40s @ ${pair.shiftAt}s`,
      ms: shift400Check.ms,
      summary: shift400Summary,
      localized: overlaps(shift400Summary.top1, pair.shiftAt, analyzed.value.meta.duration),
      diffScore: shiftDiff.score,
    });

    // 2. Shift +0.15s (subtle timing drift)
    const shift150Path = path.join(pairDir, 'shift-150ms.mp4');
    await makeShiftVariant(ffmpeg.path, renderPath, shift150Path, pair.shiftAt, 0.15);
    const shift150Check = await timed(() => checkVideo({ ref: pair.id, render: shift150Path }, silent, deps));
    const shift150Summary = summarizeCheck(shift150Check.value);
    const shift150Diff = await diffRange(
      { from: String(pair.shiftAt), to: String(pair.shiftAt + 2), ref: pair.id, render: shift150Path },
      silent,
      deps,
    );
    perturbations.push({
      pairId: pair.id,
      pairStatus: pair.status,
      fault: `shift +0.15s @ ${pair.shiftAt}s`,
      ms: shift150Check.ms,
      summary: shift150Summary,
      localized: overlaps(shift150Summary.top1, pair.shiftAt, analyzed.value.meta.duration),
      diffScore: shift150Diff.score,
    });

    // 3. 1.0s freeze at freezeAt
    if (pair.freezeAt !== null) {
      const freezePath = path.join(pairDir, 'freeze-1s.mp4');
      await makeFreezeVariant(ffmpeg.path, renderPath, freezePath, pair.freezeAt, 1.0);
      const freezeCheck = await timed(() => checkVideo({ ref: pair.id, render: freezePath }, silent, deps));
      const freezeSummary = summarizeCheck(freezeCheck.value);
      const freezeDiff = await diffRange(
        { from: String(pair.freezeAt), to: String(pair.freezeAt + 2), ref: pair.id, render: freezePath },
        silent,
        deps,
      );
      perturbations.push({
        pairId: pair.id,
        pairStatus: pair.status,
        fault: `freeze 1.0s @ ${pair.freezeAt}s`,
        ms: freezeCheck.ms,
        summary: freezeSummary,
        localized: overlaps(freezeSummary.top1, Math.max(0, pair.freezeAt - 0.5), pair.freezeAt + 1.5),
        diffScore: freezeDiff.score,
      });
    }
  }

  // Sweep thresholds strictly on verified clean 1:1 pairs vs injected faults on those clean pairs.
  const oneToOneClean = pairResults.filter((p) => p.status === 'clean-1:1').map((p) => p.clean);
  const faultRows = perturbations.filter((p) => p.pairStatus === 'clean-1:1').map((p) => p.summary);
  const sweep = thresholdSweep(oneToOneClean, faultRows);

  const report = { corpusDir, pairs: pairResults, perturbations, sweep };
  await rm(workDir, { recursive: true, force: true });
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatMarkdown(report));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

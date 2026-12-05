import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import {
  analyzeVideo,
  buildContactSheet,
  buildPalette,
  buildSeries,
  checkVideo,
  createOutput,
  detectBeats,
  detectScenes,
  diffRange,
  extractFrames,
  findOnPath,
  probeMedia,
  rankWindows,
  resolveFfmpeg,
  resolveFfprobe,
  sampleFrames,
  signalFps,
  slidingWindows,
  zoom,
} from '../dist/index.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(scriptDir, '..');
const workDir = path.join(packageDir, '.test-tmp', 'perf-bench');
const silent = createOutput({}, { stdout: { write: () => true }, stderr: { write: () => true } });

const args = new Set(process.argv.slice(2));
const jsonMode = args.has('--json');
const quickMode = args.has('--quick');

async function dirSizeBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full);
    } else if (entry.isFile()) {
      total += (await stat(full)).size;
    }
  }
  return total;
}

function mb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function round1(ms) {
  return Math.round(ms * 10) / 10;
}

async function timeFn(fn) {
  const start = performance.now();
  const value = await fn();
  const elapsedMs = round1(performance.now() - start);
  const rssMb = mb(process.memoryUsage().rss);
  return { value, elapsedMs, rssMb };
}

async function makeSyntheticClip(ffmpegPath, file, { duration, width, height, fps = 30 }) {
  const size = `${width}x${height}`;
  const seg = Math.max(1, Math.floor(duration / 4));
  const last = Math.max(1, duration - seg * 3);
  const shots = [
    `testsrc2=s=${size}:r=${fps},trim=duration=${seg},setpts=PTS-STARTPTS[a]`,
    `mandelbrot=s=${size}:r=${fps},trim=duration=${seg},setpts=PTS-STARTPTS[b]`,
    `life=s=${size}:r=${fps}:seed=7:mold=10:ratio=0.3:life_color=#ff00ff:death_color=#003300,trim=duration=${seg},setpts=PTS-STARTPTS[c]`,
    `cellauto=s=${size}:r=${fps}:rule=110,trim=duration=${last},setpts=PTS-STARTPTS[d]`,
    '[a][b][c][d]concat=n=4:v=1:a=0,format=yuv420p[v]',
  ].join(';');

  await execa(ffmpegPath, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.7*sin(2*PI*440*t)\\,0):s=22050:d=${duration}`,
    '-filter_complex', shots,
    '-map', '[v]', '-map', '0:a', '-shortest',
    '-r', String(fps), '-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'aac',
    file,
  ]);
}

async function measureAnalyzeStages(tools, videoPath, stageDir) {
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });
  const stages = {};

  const probe = await timeFn(() => probeMedia(tools, videoPath));
  stages.probeMediaMs = probe.elapsedMs;

  const frames = await timeFn(() => extractFrames(tools, videoPath, path.join(stageDir, 'frames'), { fps: 4 }));
  stages.extractFramesMs = frames.elapsedMs;

  const scenes = await timeFn(() => detectScenes(tools, videoPath, { threshold: 0.3, duration: probe.value.duration }));
  stages.detectScenesMs = scenes.elapsedMs;

  const beats = await timeFn(() => detectBeats(tools, videoPath, probe.value.audioStreams[0]?.index ?? null));
  stages.detectBeatsMs = beats.elapsedMs;

  const paletteSamples = await timeFn(() => sampleFrames(tools, videoPath, path.join(stageDir, 'samples.rgb'), 4));
  const paletteBuild = await timeFn(async () => buildPalette(paletteSamples.value, scenes.value.scenes, 4));
  stages.paletteMs = round1(paletteSamples.elapsedMs + paletteBuild.elapsedMs);

  const sheet = await timeFn(() =>
    buildContactSheet(tools, videoPath, path.join(stageDir, 'contact-sheet.jpg'), {
      duration: probe.value.duration,
      tiles: Math.min(36, Math.max(1, frames.value.length)),
    }),
  );
  stages.contactSheetMs = sheet.elapsedMs;

  return stages;
}

function measurePureJsSignalLoop(durationSeconds = 60, sampleRate = 4) {
  const sigFps = signalFps(sampleRate);
  const totalSigFrames = durationSeconds * sigFps;
  const frameBytes = 48 * 48 * 3;
  const refRaw = new Uint8Array(totalSigFrames * frameBytes);
  const renderRaw = new Uint8Array(totalSigFrames * frameBytes);
  for (let i = 0; i < refRaw.length; i += 97) {
    refRaw[i] = (i * 13) & 255;
    renderRaw[i] = (i * 17) & 255;
  }

  const start = performance.now();
  const count = durationSeconds * sampleRate;
  const ref = buildSeries(refRaw, { signalRate: sigFps, sampleRate, count });
  const render = buildSeries(renderRaw, { signalRate: sigFps, sampleRate, count });
  const times = Array.from({ length: count }, (_, k) => k / sampleRate);
  const ssim = Array.from({ length: count }, () => 0.5);
  const signals = { from: 0, to: durationSeconds, fps: sampleRate, times, ref, render, ssim, cuts: [] };
  const windows = slidingWindows(count, sampleRate * 2, sampleRate);
  const ranked = rankWindows(signals, windows);
  const elapsedMs = round1(performance.now() - start);
  return { durationSeconds, sampleRate, sigFps, windows: ranked.length, elapsedMs, rssMb: mb(process.memoryUsage().rss) };
}

function formatMarkdown(report) {
  const lines = [];
  lines.push('# Bayaan Phase 1 Performance & Calibration Report');
  lines.push('');
  lines.push(`- Node: \`${report.env.node}\` · Platform: \`${report.env.platform}/${report.env.arch}\``);
  lines.push(`- Bundled ffmpeg: \`${report.env.bundledFfmpeg}\``);
  lines.push(`- System ffmpeg: \`${report.env.systemFfmpeg ?? 'not found'}\``);
  lines.push('');
  lines.push('## 1. CLI Runtime & Resource Scaling (bundled ffmpeg)');
  lines.push('');
  lines.push('| Profile | analyze (ms) | check (ms) | diff 2s (ms) | zoom 2s (ms) | Peak RSS (MB) | `.bayaan/` disk (MB) |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of report.scaling) {
    lines.push(
      `| ${row.profile} | ${row.analyzeMs} | ${row.checkMs} | ${row.diffMs} | ${row.zoomMs} | ${row.peakRssMb} | ${row.diskMb} |`,
    );
  }
  lines.push('');
  lines.push('## 2. `analyzeVideo` Stage Breakdown (ms)');
  lines.push('');
  lines.push('| Profile | probe | extractFrames | detectScenes | detectBeats | palette | contactSheet |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of report.scaling) {
    const s = row.analyzeStages;
    lines.push(
      `| ${row.profile} | ${s.probeMediaMs} | ${s.extractFramesMs} | ${s.detectScenesMs} | ${s.detectBeatsMs} | ${s.paletteMs} | ${s.contactSheetMs} |`,
    );
  }
  lines.push('');
  lines.push('## 3. Pure-JS Signal Processing Microbenchmark (`buildSeries` + `rankWindows`)');
  lines.push('');
  lines.push(
    `- 60s @ ${report.jsMicro.sampleRate} fps (${report.jsMicro.sigFps} signal fps, ${report.jsMicro.windows} windows): **${report.jsMicro.elapsedMs} ms** (RSS ${report.jsMicro.rssMb} MB)`,
  );
  if (report.ffmpegComparison) {
    lines.push('');
    lines.push('## 4. Bundled vs System ffmpeg (`15s 1280x720`)');
    lines.push('');
    lines.push(
      `- Bundled: \`analyze\` ${report.ffmpegComparison.bundled.analyzeMs} ms · \`check\` ${report.ffmpegComparison.bundled.checkMs} ms`,
    );
    lines.push(
      `- System:  \`analyze\` ${report.ffmpegComparison.system.analyzeMs} ms · \`check\` ${report.ffmpegComparison.system.checkMs} ms`,
    );
  }
  return lines.join('\n');
}

async function runProfile(profile, ffmpegPath, ffprobePath, resolveOverrides) {
  const profileDir = path.join(workDir, profile.id);
  await rm(profileDir, { recursive: true, force: true });
  await mkdir(profileDir, { recursive: true });
  const refPath = path.join(profileDir, 'ref.mp4');
  const renderPath = path.join(profileDir, 'render.mp4');
  await makeSyntheticClip(ffmpegPath, refPath, profile);
  await makeSyntheticClip(ffmpegPath, renderPath, profile);

  const tools = { ffmpeg: ffmpegPath, ffprobe: ffprobePath, exec: execaShim };
  const deps = { cwd: profileDir, resolve: resolveOverrides };

  const analyzeRes = await timeFn(() => analyzeVideo(refPath, { name: 'ref', fps: 4 }, deps));
  const checkRes = await timeFn(() => checkVideo({ ref: 'ref', render: renderPath }, silent, deps));
  const diffRes = await timeFn(() =>
    diffRange({ from: '1', to: '3', ref: 'ref', render: renderPath }, silent, deps),
  );
  const zoomRes = await timeFn(() => zoom(refPath, { from: '1', to: '3', fps: '30' }, silent, deps));
  const analyzeStages = await measureAnalyzeStages(tools, refPath, path.join(profileDir, 'stages'));

  const diskBytes = await dirSizeBytes(path.join(profileDir, '.bayaan'));
  return {
    profile: profile.label,
    analyzeMs: analyzeRes.elapsedMs,
    checkMs: checkRes.elapsedMs,
    diffMs: diffRes.elapsedMs,
    zoomMs: zoomRes.elapsedMs,
    peakRssMb: Math.max(analyzeRes.rssMb, checkRes.rssMb, diffRes.rssMb, zoomRes.rssMb),
    diskMb: mb(diskBytes),
    analyzeStages,
  };
}

async function execaShim(file, execArgs, options) {
  const result = await execa(file, execArgs, {
    cwd: options?.cwd,
    reject: false,
  });
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

async function main() {
  if (!existsSync(path.join(packageDir, 'dist', 'index.js'))) {
    throw new Error('Built dist/index.js not found. Run `npm run build` first.');
  }
  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });

  const bundledResolve = { env: {}, findOnPath: () => undefined };
  const [bundledFfmpeg, bundledFfprobe] = await Promise.all([
    resolveFfmpeg(bundledResolve),
    resolveFfprobe(bundledResolve),
  ]);
  const systemFfmpegPath = findOnPath('ffmpeg');
  const systemFfprobePath = findOnPath('ffprobe');

  const profiles = quickMode
    ? [
        { id: '5s-320p', label: '5s 320x180@30', duration: 5, width: 320, height: 180, fps: 30 },
        { id: '15s-720p', label: '15s 1280x720@30', duration: 15, width: 1280, height: 720, fps: 30 },
      ]
    : [
        { id: '5s-320p', label: '5s 320x180@30', duration: 5, width: 320, height: 180, fps: 30 },
        { id: '15s-320p', label: '15s 320x180@30', duration: 15, width: 320, height: 180, fps: 30 },
        { id: '60s-320p', label: '60s 320x180@30', duration: 60, width: 320, height: 180, fps: 30 },
        { id: '15s-720p', label: '15s 1280x720@30', duration: 15, width: 1280, height: 720, fps: 30 },
        { id: '60s-720p', label: '60s 1280x720@30', duration: 60, width: 1280, height: 720, fps: 30 },
      ];

  const scaling = [];
  for (const profile of profiles) {
    scaling.push(await runProfile(profile, bundledFfmpeg.path, bundledFfprobe.path, bundledResolve));
  }

  let ffmpegComparison = null;
  if (systemFfmpegPath && systemFfprobePath) {
    const sysEnv = { env: { BAYAAN_FFMPEG: systemFfmpegPath, BAYAAN_FFPROBE: systemFfprobePath } };
    const sysRow = await runProfile(
      { id: 'sys-15s-720p', label: '15s 1280x720@30 (system)', duration: 15, width: 1280, height: 720, fps: 30 },
      systemFfmpegPath,
      systemFfprobePath,
      sysEnv,
    );
    const bundledRow = scaling.find((r) => r.profile === '15s 1280x720@30');
    if (bundledRow) {
      ffmpegComparison = {
        bundled: { analyzeMs: bundledRow.analyzeMs, checkMs: bundledRow.checkMs },
        system: { analyzeMs: sysRow.analyzeMs, checkMs: sysRow.checkMs },
      };
    }
  }

  const jsMicro = measurePureJsSignalLoop(60, 4);
  const report = {
    env: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      bundledFfmpeg: bundledFfmpeg.path,
      systemFfmpeg: systemFfmpegPath ?? null,
    },
    scaling,
    jsMicro,
    ffmpegComparison,
  };

  await rm(workDir, { recursive: true, force: true });
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatMarkdown(report));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

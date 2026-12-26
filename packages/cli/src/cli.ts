#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import { profileAudio } from './audio/profile.js';
import { searchMusic, searchSfx } from './audio/search.js';
import { buildAudio } from './commands/audio-build.js';
import { runBeats, type BeatsOptions } from './commands/beats.js';
import { flattenText } from './text.js';
import { runAnalyze } from './commands/analyze.js';
import { runAudit } from './commands/audit.js';
import { DEFAULT_CHECK_FPS, DEFAULT_CHECK_TOP, DEFAULT_CHECK_WINDOW, runCheck, type CheckOptions } from './commands/check.js';
import { runCompare } from './commands/compare.js';
import { runComposite, type CompositeOptions } from './commands/composite.js';
import { runCutout, type CutoutOptions } from './commands/cutout.js';
import { DEFAULT_DIFF_FPS, runDiff, type DiffOptions } from './commands/diff.js';
import { DEFAULT_CHECK_THRESHOLD, DEFAULT_DIFF_THRESHOLD, DEFAULT_WEIGHTS } from './diff/metrics.js';
import { runDoctor } from './commands/doctor.js';
import { runExportMlt, runExportOtio, type ExportEditOptions } from './commands/export.js';
import { runGrade, type GradeOptions } from './commands/grade.js';
import { runInit, type InitOptions } from './commands/init.js';
import { DEFAULT_INSPECT_COLUMNS, DEFAULT_INSPECT_TILES, runInspect, type InspectOptions } from './commands/inspect.js';
import { runNew } from './commands/new.js';
import { runPatch, type PatchOptions } from './commands/patch.js';
import { runRemuxAudio, type RemuxAudioOptions } from './commands/remux-audio.js';
import { runRenderOverlay, type RenderOverlayOptions } from './commands/render-overlay.js';
import { runRoute, type RouteOptions } from './commands/route.js';
import { runStart, type StartOptions } from './commands/start.js';
import { runSync, type SyncOptions } from './commands/sync.js';
import { retimeTimeline, rollTimeline, type RetimeOptions, type RollOptions } from './commands/timeline-retime.js';
import { runTracks } from './commands/tracks.js';
import { runTranscribe, type TranscribeOptions } from './commands/transcribe.js';
import { runVfxPresets, runVfxRender, type VfxRenderOptions } from './commands/vfx.js';
import { AGENT_IDS, agentTarget } from './init/agents.js';
import { runRenderRange, type RenderRangeOptions } from './commands/render-range.js';
import { runZoom, type ZoomOptions } from './commands/zoom.js';
import { BayaanError, ExitCode } from './errors.js';
import { createExec } from './ffmpeg/run.js';
import { createOutput, type Output } from './output.js';
import { VERSION } from './version.js';

interface GlobalOptions {
  json?: boolean;
  verbose?: boolean;
}

function outputFor(command: Command): Output {
  return createOutput(command.optsWithGlobals<GlobalOptions>());
}

function showEdit(command: Command, result: Awaited<ReturnType<typeof retimeTimeline>>) {
  const output = outputFor(command);
  output.result(result);
  output.info(`${result.dryRun ? 'Preview' : 'Timeline'}: ${result.oldDuration} → ${result.newDuration} frames at ${result.fps} fps`);
  for (const c of result.changes) {
    output.info(`  ${c.kind} ${c.id}: start ${c.from} → ${c.newFrom}, duration ${c.durationInFrames} → ${c.newDurationInFrames}`);
  }
  output.info(`  Beats: ${result.movedBeats} moved, ${result.removedBeats} removed`);
  if (result.audio) output.info(`  Audio: ${result.audio.samples} samples at ${result.audio.sampleRate} Hz`);
  for (const warning of result.warnings) output.info(`  warn   ${warning}`);
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('bayaan')
    .description('Turn a reference video into your own Remotion video.')
    .version(VERSION)
    .option('--json', 'print machine-readable JSON output')
    .option('--verbose', 'log underlying ffmpeg/ffprobe/remotion commands to stderr')
    .exitOverride();

  program
    .command('doctor')
    .description('Check Node, ffmpeg/ffprobe, Remotion, STT, NLE engines, and subject matting availability')
    .action(async (_options: unknown, command: Command) => {
      const output = outputFor(command);
      const exec = createExec();
      process.exitCode = await runDoctor(output, {
        resolve: { exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }) },
      });
    });

  program
    .command('init')
    .description('Install the bayaan agent skills into this project and add .gitignore entries')
    .option('--agents <list>', `comma-separated agents: ${AGENT_IDS.join(', ')}, all (default: detected, else prompt, else all)`)
    .option('--dir <project>', 'project directory (default: current directory)')
    .option('--yes', 'never prompt: use detected agents, else all')
    .addHelpText(
      'after',
      '\nSkill locations: ' +
        AGENT_IDS.map((agent) => `${agent} → ${agentTarget(agent).dir}/`).join(', ') +
        '.\nRe-running updates bayaan-* skills in place; other files are never touched or deleted.',
    )
    .action(async (options: InitOptions, command: Command) => {
      process.exitCode = await runInit(outputFor(command), options);
    });

  const timeline = program.command('timeline').description('Edit scene timing and linked audio');
  timeline.command('retime')
    .description('Resize a scene at its tail, ripple later timings and rebuild linked audio')
    .requiredOption('--scene <id>', 'scene ID in src/timeline.ts')
    .option('--frames <count>', 'new scene duration in whole frames', Number)
    .option('--seconds <duration>', 'new duration in seconds, rounded to the nearest frame', Number)
    .option('--project <dir>', 'Remotion project directory', '.')
    .option('--config <file>', 'project-relative audio recipe (auto-detect .bayaan/audio.json)')
    .option('--dry-run', 'preview and validate including audio without writing project files')
    .action(async (options: RetimeOptions, command: Command) => {
      showEdit(command, await retimeTimeline(options));
    });
  timeline.command('roll')
    .description('Move one shared scene cut and rebuild linked audio without shifting later cuts or changing total duration')
    .requiredOption('--from-frame <frame>', 'current first frame of the incoming scene (absolute, zero-based)', Number)
    .requiredOption('--to-frame <frame>', 'new first frame of the incoming scene (absolute, zero-based)', Number)
    .option('--project <dir>', 'Remotion project directory', '.')
    .option('--config <file>', 'project-relative audio recipe (auto-detect .bayaan/audio.json)')
    .option('--dry-run', 'preview and validate including audio without writing project files')
    .action(async (options: RollOptions, command: Command) => {
      showEdit(command, await rollTimeline(options));
    });

  const audio = program.command('audio').description('Profile tracks and build timeline-linked score and effects');
  audio.command('profile')
    .description('Measure BPM, RMS, peaks and candidate song sections for a local track')
    .argument('<track>', 'local audio or video file')
    .option('--window <seconds>', 'energy window (0.1–60 seconds)', '10')
    .action(async (track: string, options: { window: string }, command: Command) => {
      const output = outputFor(command);
      const result = await profileAudio(track, Number(options.window));
      output.result(result);
      output.info(`${result.durationSeconds}s · ${result.bpm ?? 'unknown'} BPM · RMS ${result.rmsDb} dBFS · peak ${result.peakDb} dBFS`);
      for (const section of result.sections) output.info(`  ${section.start}–${section.end}s ${section.label} (${section.avgDb} dBFS)`);
    });
  audio.command('build')
    .description('Compile score, SFX, dialogue and credits against src/timeline.ts or --edit .bayaan/edit.json')
    .option('--project <dir>', 'project directory', '.')
    .option('--config <file>', 'project-relative JSON recipe', '.bayaan/audio.json')
    .option('--edit <file>', 'use an edit.json graph for timing instead of src/timeline.ts')
    .option('--snap-beats <file>', 'optional beats.json path to snap --edit cuts to strong beats identically to composite')
    .option('--snap-tolerance <seconds>', 'maximum seconds to shift a cut when --snap-beats is set (default: 0.45)')
    .action(async (options: { project: string; config: string; edit?: string; snapBeats?: string; snapTolerance?: string }, command: Command) => {
      const output = outputFor(command);
      const result = await buildAudio(options.config, options.project, {
        edit: options.edit,
        snapBeats: options.snapBeats,
        snapTolerance: options.snapTolerance,
      });
      output.result(result);
      output.info(`Built ${result.samples} samples at ${result.sampleRate} Hz → ${Object.values(result.files).join(', ')}`);
      if (result.measured) output.info(`  ${result.measured.integratedLufs} LUFS · ${result.measured.truePeakDbfs} dBTP`);
      for (const warning of result.warnings) output.info(`  warn   ${warning}`);
    });

  program
    .command('beats')
    .argument('<media>', 'local audio (.wav, .mp3, .m4a, .flac) or video (.mp4, .mov) file')
    .description('Detect beat onsets, BPM, and audio dynamics from any audio or video file (outputs beats.json)')
    .option('--out <file>', 'optional JSON file path inside the project (e.g. .bayaan/beats.json)')
    .option('--project <dir>', 'project directory for resolving --out (default: current directory)')
    .action(async (media: string, options: BeatsOptions, command: Command) => {
      process.exitCode = await runBeats(media, options, outputFor(command));
    });

  program.command('music').description('Discover music metadata online (explicit opt-in)')
    .command('search')
    .description('Send a query to Openverse for CC0 and CC BY music metadata; verify licenses before use')
    .argument('<query>', '1-2 search keywords work best on Openverse (e.g. "cinematic", "dark piano")')
    .option('--limit <count>', 'maximum results (1–20)', '10')
    .action(async (query: string, options: { limit: string }, command: Command) => {
      const output = outputFor(command);
      const result = await searchMusic(query, Number(options.limit));
      output.result(result);
      output.info(`${result.results.length} Openverse results. Verify rights and attribution at the source.`);
      if (result.results.length === 0) {
        output.info('  tip  Openverse matches all words strictly; try 1-2 broader keywords (e.g. "cinematic", "suspense", "dark piano").');
      }
      for (const item of result.results) {
        output.info(flattenText(`  ${item.title} — ${item.creator ?? 'unknown'} · ${item.license} · ${item.landingUrl}`));
      }
    });

  program.command('sfx').description('Discover sound effect and Foley metadata online (explicit opt-in)')
    .command('search')
    .description('Send a query to Openverse for CC0 and CC BY sound effects metadata; verify licenses before use')
    .argument('<query>', '1-2 search keywords work best on Openverse (e.g. "whoosh", "door creak")')
    .option('--limit <count>', 'maximum results (1–20)', '10')
    .action(async (query: string, options: { limit: string }, command: Command) => {
      const output = outputFor(command);
      const result = await searchSfx(query, Number(options.limit));
      output.result(result);
      output.info(`${result.results.length} Openverse SFX results. Verify rights and attribution at the source.`);
      if (result.results.length === 0) {
        output.info('  tip  Openverse matches all words strictly; try 1-2 broader keywords (e.g. "whoosh", "footsteps", "impact").');
      }
      for (const item of result.results) {
        output.info(flattenText(`  ${item.title} — ${item.creator ?? 'unknown'} · ${item.license} · ${item.landingUrl}`));
      }
    });

  program
    .command('tracks')
    .description('Profile audio streams across raw multi-track media files (silent, duplicate, or distinct)')
    .argument('<files...>', 'media files to profile')
    .action(async (files: string[], _options: unknown, command: Command) => {
      process.exitCode = await runTracks(files, outputFor(command));
    });

  program
    .command('sync')
    .description('Align multi-POV media files onto a master clock via FFT envelope correlation and optional transcript anchors')
    .requiredOption('--master <file>', 'master reference media file')
    .option('--transcripts <dir>', 'directory containing canonical transcript JSON files for phrase-anchor refinement')
    .option('--out <file>', 'output offsets JSON path (default: .bayaan/sync/offsets.json)')
    .argument('<targets...>', 'target media files to align onto --master')
    .action(async (targets: string[], options: SyncOptions, command: Command) => {
      process.exitCode = await runSync(targets, options, outputFor(command));
    });

  program
    .command('transcribe')
    .description('Transcribe audio/video (or import .srt/.vtt/.json, or --merge synced transcripts)')
    .argument('[input]', 'audio or video file (optional when using --merge)')
    .option('--provider <name>', 'STT provider: auto, local, sarvam, deepgram, groq, openai, custom, off')
    .option('--from <file>', 'import an existing .srt, .vtt, or .json transcript instead of running STT')
    .option('--merge <offsets>', 'merge synced transcripts using an offsets.json from `bayaan sync`')
    .option('--name <name>', 'output transcript name (default: slug of input file name)')
    .option('--normalize', 'apply loudness normalization before transcription (useful for low-gain mics)')
    .option('--word-timestamps', 'extract word-level timestamps when supported by the provider (whisper-cli -ojf, OpenAI/Groq, Deepgram)')
    .option('--keyterms <list>', 'comma-separated prompt/keyterms hint for the STT provider')
    .option('--out <path>', 'custom output path inside the project (writes .json and .md)')
    .action(async (input: string | undefined, options: TranscribeOptions, command: Command) => {
      process.exitCode = await runTranscribe(input, options, outputFor(command));
    });

  program
    .command('zoom')
    .description('Re-extract one time range at high fps with a motion contact sheet and frame-difference strip')
    .argument('<video>', 'reference video file')
    .requiredOption('--from <seconds>', 'range start in seconds')
    .requiredOption('--to <seconds>', 'range end in seconds')
    .option('--fps <fps>', 'extraction frame rate (1-120)', '30')
    .option('--out <dir>', 'output directory inside the project (default: .bayaan/zoom/<from>-<to>@<fps>)')
    .action(async (video: string, options: ZoomOptions, command: Command) => {
      process.exitCode = await runZoom(video, options, outputFor(command));
    });

  program
    .command('analyze')
    .description('Analyze a reference video into .bayaan/reference/<name>/ (frames, scenes, beats, palette)')
    .argument('<video>', 'path to the reference video')
    .option('--fps <fps>', 'frames per second to extract', '4')
    .option('--name <name>', 'reference name, slugified to lowercase letters/digits/hyphens (default: slug of the file name)')
    .option('--scene-threshold <score>', 'scene-change score (0-1) above which a cut is detected', '0.3')
    .option('--with-transcript', 'transcribe audio into .bayaan/reference/<name>/transcript.json when STT is configured')
    .action(async (video: string, options: { fps: string; name?: string; sceneThreshold: string; withTranscript?: boolean }, command: Command) => {
      const output = outputFor(command);
      const exec = createExec();
      process.exitCode = await runAnalyze(output, video, options, {
        exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
      });
    });

  program
    .command('inspect')
    .description('Render a visual contact sheet + timestamp grid for any local clip or render')
    .argument('<video>', 'path to the local video file')
    .option('--fps <fps>', 'target sampling rate (overrides default --tiles when --tiles is omitted)')
    .option('--step <seconds>', 'sample one tile every N seconds using fast input-side keyframe seeking')
    .option('--tiles <n>', 'number of tiles evenly spaced across the range', String(DEFAULT_INSPECT_TILES))
    .option('--columns <n>', 'columns in the contact sheet grid', String(DEFAULT_INSPECT_COLUMNS))
    .option('--from <seconds>', 'range start in seconds')
    .option('--to <seconds>', 'range end in seconds')
    .option('--out <file>', 'output JPG path inside the project (default: .bayaan/inspect/<name>.jpg)')
    .option('--fast-seek', 'use fast input-side keyframe seeks for multi-hour raw footage (skips full-decode QA)')
    .option('--no-audio-qc', 'skip audio loudness, beat and cut-to-audio analysis')
    .option('--target-lufs <lufs>', 'target integrated loudness for warnings (default: -14)')
    .option('--max-true-peak <dbfs>', 'maximum true peak dBFS before warning (default: -1.0)')
    .action(async (video: string, options: InspectOptions, command: Command) => {
      process.exitCode = await runInspect(video, options, outputFor(command));
    });

  program
    .command('compare')
    .description('Aggregate pacing, cuts, BPM, silences and palette across analyzed references')
    .argument('[refs...]', 'reference names to compare (default: all under .bayaan/reference/)')
    .action(async (refs: string[], _options: unknown, command: Command) => {
      process.exitCode = await runCompare(refs, outputFor(command));
    });

  program
    .command('new')
    .description('Scaffold a Remotion project from an analyzed reference or as a blank project')
    .argument('[dir]', 'project directory (default: current directory)')
    .option('--from-ref <name>', 'reference analyzed with `bayaan analyze` (.bayaan/reference/<name>)')
    .option('--blank', 'scaffold a clean blank Remotion project without copying reference media or scene stubs')
    .option('--fps <fps>', 'frame rate for --blank projects (default: 60)')
    .option('--width <px>', 'width in pixels for --blank projects (default: 1920)')
    .option('--height <px>', 'height in pixels for --blank projects (default: 1080)')
    .option('--duration <seconds>', 'duration in seconds for --blank projects (default: 60)')
    .option('--no-ref-audio', 'skip extracting/copying public/audio/reference.* from the reference video')
    .option('--srt <file>', 'optional SRT/VTT subtitle file to generate src/lyrics.ts with cue and pause frames')
    .option('--force', 'scaffold into a non-empty directory, backing up existing generated files before overwriting')
    .addHelpText(
      'after',
      '\nWith --from-ref, the reference is read from <dir>/.bayaan/reference/<name>/ if present; otherwise it is copied\n' +
        'there from ./.bayaan/reference/<name>/ so the new project is self-contained.',
    )
    .action(
      async (
        dir: string | undefined,
        options: {
          fromRef?: string;
          blank?: boolean;
          fps?: string;
          width?: string;
          height?: string;
          duration?: string;
          refAudio?: boolean;
          force?: boolean;
          srt?: string;
        },
        command: Command,
      ) => {
      const output = outputFor(command);
      const exec = createExec();
      process.exitCode = await runNew(output, dir, options, {
        exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
      });
    });

  program
    .command('start')
    .description('Analyze a reference video, scaffold a Remotion project and install agent skills in one step')
    .argument('<video>', 'path to the local reference video')
    .argument('[dir]', 'project directory (default: ./<reference-name>)')
    .option('--name <name>', 'reference name, slugified to lowercase letters/digits/hyphens (default: slug of the file name)')
    .option('--fps <fps>', 'frames per second to extract', '4')
    .option('--scene-threshold <score>', 'scene-change score (0-1) above which a cut is detected', '0.3')
    .option('--srt <file>', 'optional SRT/VTT subtitle file to generate src/lyrics.ts with cue and pause frames')
    .option('--agents <list>', `comma-separated agents: ${AGENT_IDS.join(', ')}, all (default: detected, else prompt, else all)`)
    .option('--yes', 'never prompt: use detected agents, else all')
    .option('--force', 'scaffold into a non-empty directory, backing up existing generated files before overwriting')
    .option('--install', 'run `npm install` inside the new project directory')
    .action(async (video: string, dir: string | undefined, options: StartOptions, command: Command) => {
      process.exitCode = await runStart(outputFor(command), video, dir, options);
    });

  program
    .command('grade')
    .description('Apply a 3D .cube LUT, contrast/saturation, vignette and subtle luma grain via FFmpeg')
    .argument('<input>', 'input video file')
    .requiredOption('--out <file>', 'output MP4 path inside the project')
    .option('--lut <file>', '3D .cube LUT file path')
    .option('--intensity <strength>', 'LUT blend strength from 0 to 1', '1')
    .option('--grain <amount>', 'subtle luma-only film grain amount from 0 to 30', '0')
    .option('--vignette <amount>', 'vignette strength from 0 to 1', '0')
    .option('--contrast <value>', 'contrast multiplier from 0.5 to 2', '1')
    .option('--saturation <value>', 'saturation multiplier from 0 to 2', '1')
    .option('--crf <value>', 'x264 CRF quality from 0 to 51 (lower is higher quality)', '18')
    .action(async (input: string, options: GradeOptions, command: Command) => {
      process.exitCode = await runGrade(input, options, outputFor(command));
    });

  program
    .command('cutout')
    .description('Extract a full-range grayscale luma matte MP4 (chroma/luma keying, RVM ONNX, or BAYAAN_MATTE_CMD)')
    .argument('<input>', 'input video file')
    .requiredOption('--out <file>', 'output grayscale matte .mp4/.mov path inside the project')
    .option('--backend <name>', 'matting backend: auto, chroma, luma, rvm, or custom', 'auto')
    .option('--key-color <hex>', 'key color preset (green, blue) or hex (#00FF00 / 0x00FF00) for chroma keying')
    .option('--similarity <value>', 'chroma color similarity threshold (>0 to 1)', '0.28')
    .option('--blend <value>', 'chroma/luma edge softness blend (0 to 1)', '0.08')
    .option('--luma-threshold <value>', 'luma keying threshold (0 to 1)', '0.1')
    .option('--luma-tolerance <value>', 'luma keying tolerance (>0 to 1)', '0.1')
    .option('--feather <px>', 'optional Gaussian edge feather radius in pixels (0-20)', '0')
    .option('--invert', 'invert matte polarity (black=foreground, white=background)')
    .option('--fg-out <file>', 'optional alpha foreground output (.mov ProRes 4444 or .webm VP9)')
    .option('--despill <mode>', 'spill suppression for --fg-out: none, green, or blue', 'none')
    .option('--downsample <ratio>', 'RVM ONNX downsample_ratio override (0.1-1.0, auto by resolution)')
    .option('--crf <value>', 'H.264/VP9 CRF quality from 0 to 51 (lower is higher quality)', '14')
    .option('--from <seconds>', 'optional trim start in seconds')
    .option('--to <seconds>', 'optional trim end in seconds')
    .option('--project <dir>', 'project directory (default: current directory)')
    .action(async (input: string, options: CutoutOptions, command: Command) => {
      process.exitCode = await runCutout(input, options, outputFor(command));
    });

  program
    .command('render-overlay')
    .description('Render a transparent Remotion overlay (ProRes 4444 .mov or VP9 .webm with alpha channel)')
    .requiredOption('--out <file>', 'output .mov (prores) or .webm (vp9) path inside the project')
    .option('--codec <name>', 'overlay alpha codec: prores (default for .mov) or vp9 (default for .webm)')
    .option('--composition <id>', 'composition id when the project registers several')
    .option('--from <seconds>', 'optional start time in seconds')
    .option('--to <seconds>', 'optional end time in seconds')
    .option('--entry <file>', 'Remotion entry point, relative to the project', 'src/index.ts')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .option(
      '--browser-executable <path>',
      'custom Chromium/Chrome headless binary path (or set BAYAAN_BROWSER_EXECUTABLE)',
    )
    .action(async (options: RenderOverlayOptions, command: Command) => {
      process.exitCode = await runRenderOverlay(options, outputFor(command));
    });

  program
    .command('composite')
    .description('Composite .bayaan/edit.json clips, transitions, transparent overlays and audio via FFmpeg or MLT (melt)')
    .requiredOption('--out <file>', 'output MP4/MOV path inside the project')
    .option('--edit <file>', 'path to edit graph JSON', '.bayaan/edit.json')
    .option('--project <dir>', 'project directory (default: current directory)')
    .option('--engine <name>', 'compositor backend: auto, ffmpeg, or melt', 'auto')
    .option('--crf <value>', 'x264 CRF quality from 0 to 51 (lower is higher quality)', '18')
    .option('--snap-beats <file>', 'optional beats.json path (from bayaan beats/analyze) to snap internal clip cuts to strong beats')
    .option('--snap-tolerance <seconds>', 'maximum seconds to shift a cut when --snap-beats is set (default: 0.45)')
    .option('--loudnorm [targetLufs]', 'normalize output audio loudness via EBU R128 loudnorm (default -14 LUFS, range -30..-5)')
    .action(async (options: CompositeOptions, command: Command) => {
      process.exitCode = await runComposite(options, outputFor(command));
    });

  const exportCmd = program
    .command('export')
    .description('Export .bayaan/edit.json to open NLE formats (OpenTimelineIO .otio, MLT/Kdenlive .mlt/.kdenlive)');

  exportCmd
    .command('otio')
    .description('Export .bayaan/edit.json as an OpenTimelineIO (.otio) timeline for Resolve, Kdenlive, Premiere or FCP')
    .requiredOption('--out <file>', 'output .otio file path inside the project')
    .option('--edit <file>', 'path to edit graph JSON', '.bayaan/edit.json')
    .option('--project <dir>', 'project directory (default: current directory)')
    .option('--relative-paths', 'emit project-relative media paths instead of file:// absolute URIs')
    .option('--bake-mattes', 'pre-bake matted overlays into ProRes 4444 alpha .mov clips in <out>-mattes/ for turnkey NLE transparency')
    .action(async (options: ExportEditOptions, command: Command) => {
      process.exitCode = await runExportOtio(options, outputFor(command));
    });

  exportCmd
    .command('mlt')
    .description('Export .bayaan/edit.json as an MLT / Kdenlive XML file (.mlt or .kdenlive)')
    .requiredOption('--out <file>', 'output .mlt or .kdenlive file path inside the project')
    .option('--edit <file>', 'path to edit graph JSON', '.bayaan/edit.json')
    .option('--project <dir>', 'project directory (default: current directory)')
    .option('--relative-paths', 'emit project-relative media paths instead of absolute paths')
    .action(async (options: ExportEditOptions, command: Command) => {
      process.exitCode = await runExportMlt(options, outputFor(command));
    });

  const vfxCmd = program
    .command('vfx')
    .description('Tier 3 Blender 4.x/5.x headless hero shots, 3D overlays and 32-bit filmic compositor');

  vfxCmd
    .command('presets')
    .description('List built-in Blender VFX presets and report local Blender availability')
    .action(async (_options: unknown, command: Command) => {
      process.exitCode = await runVfxPresets(outputFor(command));
    });

  vfxCmd
    .command('render')
    .description('Render a Blender preset, .blend scene, or Python script headlessly into BT.709 MP4 or transparent alpha overlay')
    .requiredOption('--out <file>', 'output .mp4, .mov, or .webm path inside the project')
    .option('--preset <name>', 'built-in preset: title-3d, device-stage, or filmic-grade')
    .option('--blend <file>', 'existing local .blend scene file to render headlessly')
    .option('--script <file>', 'project-local Blender Python (.py) script receiving --bayaan-config <json>')
    .addOption(new Option('--transparent', 'render transparent alpha background (auto-enabled for title-3d .mov; requires .mov or .webm)'))
    .addOption(new Option('--no-transparent', 'disable automatic transparent alpha background (e.g. opaque title-3d .mov)').default(undefined))
    .option('--width <px>', 'output width in even pixels (64-7680; default: 1920 or --input width)')
    .option('--height <px>', 'output height in even pixels (64-4320; default: 1080 or --input height)')
    .option('--fps <fps>', 'frame rate (1-120; default: 30, --scene-id fps, or --input fps)')
    .option('--duration <seconds>', 'duration in seconds (>0 to 120; default: 4, --scene-id, or --input duration)')
    .option('--scene-id <id>', 'inherit fps and duration from a scene ID in src/timeline.ts')
    .option('--from-frame <frame>', 'explicit start frame (1-1000000)')
    .option('--to-frame <frame>', 'explicit inclusive end frame (1-1000000, >=--from-frame, cannot combine with --duration)')
    .option('--engine <name>', 'Blender render engine: auto, eevee, or cycles', 'auto')
    .option('--render-engine <name>', 'explicit Blender render backend: cycles or eevee')
    .option('--samples <count>', 'render sample count (1-4096; preset default: 32, omitted in --blend mode unless set)')
    .option('--device <name>', 'Cycles compute device: auto, cpu, or gpu (preset default: auto, omitted in --blend mode unless set)')
    .option('--look <name>', 'color management view transform: agx, filmic, or standard (preset default: agx, omitted in --blend mode unless set)')
    .option('--draft', 'fast preview mode: adaptive sampling, capped Cycles bounces, and 8 default samples')
    .option('--cache', 'reuse cached render output from .bayaan/cache/vfx/ when inputs and options match')
    .option('--text <label>', '3D title text for --preset title-3d', 'BAYAAN')
    .option('--font <file>', 'custom .ttf/.otf/.woff font file for --preset title-3d')
    .option('--material <preset>', 'surface material preset for title-3d: metallic, matte, emissive, or light')
    .option('--scale <factor>', 'typography scale multiplier (0.2-3) for --preset title-3d')
    .option('--tracking <factor>', 'letter spacing multiplier (0.5-3, default 1.05) for --preset title-3d')
    .option('--y-offset <units>', 'vertical world Z shift (-2 to 2) for --preset title-3d (e.g. +0.4 behind subject head)')
    .option('--framing <mode>', 'camera framing preset for device-stage: hero, macro, or wide')
    .option('--lighting <mode>', 'studio lighting preset for device-stage: dark, studio, or bright')
    .option('--accent <hex>', 'accent hex color (#RRGGBB) for 3D presets', '#38BDF8')
    .option('--bg <hex>', 'background hex color (#RRGGBB) when opaque', '#090D16')
    .option('--texture <file>', 'local image/video texture for --preset device-stage screen')
    .option('--input <file>', 'input local video file (required for --preset filmic-grade)')
    .option('--exposure <stops>', 'exposure compensation stops (-3 to 3, default 0) for --preset filmic-grade')
    .option('--bloom <amount>', 'optical Fog Glow bloom strength (0 to 1) for filmic-grade', '0.35')
    .option('--dispersion <amount>', 'subtle lens chromatic dispersion (0 to 0.05) for filmic-grade', '0.004')
    .option('--vignette <amount>', 'optical compositor vignette strength (0 to 1) for filmic-grade', '0.2')
    .option('--crf <value>', 'H.264/VP9 CRF quality from 0 to 51 (lower is higher quality)', '18')
    .option('--timeout <seconds>', 'Blender render timeout in seconds (10-86400; default: 3600 or BAYAAN_BLENDER_TIMEOUT_MS)')
    .option('--project <dir>', 'project directory (default: current directory)')
    .action(async (options: VfxRenderOptions, command: Command) => {
      process.exitCode = await runVfxRender(options, outputFor(command));
    });

  program
    .command('route')
    .argument(
      '[intent]',
      'optional workflow intent: all, motion-graphics, footage-edit, text-behind-subject, hero-3d, filmic-finish, nle-handoff',
    )
    .description('Recommend optimal engine tier, fallback, skill, and commands for an editing intent based on detected local capabilities')
    .option('--project <dir>', 'project directory to probe for Remotion and STT config (default: current directory)')
    .action(async (intent: string | undefined, options: RouteOptions, command: Command) => {
      process.exitCode = await runRoute(intent, options, outputFor(command));
    });

  program
    .command('remux-audio')
    .description('Replace a rendered video audio track losslessly using Remotion WAV output or --audio')
    .requiredOption('--video <file>', 'existing rendered MP4 video')
    .requiredOption('--out <file>', 'output MP4 path')
    .option('--audio <file>', 'use an existing audio file instead of rendering audio from Remotion')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .option('--entry <file>', 'Remotion entry point (default: src/index.ts)')
    .option('--composition <id>', 'composition id when the project registers several')
    .option('--loudnorm <lufs>', 'normalize loudness to target LUFS with alimiter level=disabled')
    .option('--true-peak <dbfs>', 'true peak ceiling in dBFS when using --loudnorm (default: -1.0)')
    .action(async (options: RemuxAudioOptions, command: Command) => {
      process.exitCode = await runRemuxAudio(options, outputFor(command));
    });

  program
    .command('patch')
    .description('Re-render and splice one frame range into an existing video without a full re-render')
    .requiredOption('--video <file>', 'existing rendered MP4 video')
    .requiredOption('--frames <start-end>', 'inclusive 0-based frame range (e.g. 1734-2093)')
    .requiredOption('--out <file>', 'output MP4 path')
    .option('--keep-audio', 'copy the existing audio track losslessly instead of re-rendering audio')
    .option('--patch-video <file>', 'splice a pre-rendered patch clip covering --frames instead of running Remotion')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .option('--entry <file>', 'Remotion entry point (default: src/index.ts)')
    .option('--composition <id>', 'composition id when the project registers several')
    .action(async (options: PatchOptions, command: Command) => {
      process.exitCode = await runPatch(options, outputFor(command));
    });

  program
    .command('audit')
    .description('Pre-render audit for media EOF overflows, duplicate clips, overlapping audio, and Remotion version drift')
    .argument('[dir]', 'Remotion project directory (default: current directory)')
    .option('--check-captions <render>', 'transcribe rendered MP4 via configured STT and verify src/lyrics.ts cues')
    .option('--provider <name>', 'STT provider override for --check-captions')
    .action(async (dir: string | undefined, options: { checkCaptions?: string; provider?: string }, command: Command) => {
      process.exitCode = await runAudit(dir, outputFor(command), {}, options);
    });

  program
    .command('render-range')
    .description('Render only the frames of a Remotion composition needed to sample one time range')
    .requiredOption('--from <seconds>', 'range start in seconds')
    .requiredOption('--to <seconds>', 'range end in seconds (exclusive)')
    .option('--fps <fps>', 'sampling frame rate (default: the composition fps)')
    .option('--composition <id>', 'composition id (required when the project registers several)')
    .option('--entry <file>', 'Remotion entry point, relative to the project', 'src/index.ts')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .addHelpText(
      'after',
      '\nFrames are written to <project>/.bayaan/renders/<from>-<to>@<fps>/ with the same timestamp names as\n' +
        '`bayaan analyze` frames (e.g. t000012.250.jpg), plus a meta.json. Requires `npm install` in the project.',
    )
    .action(async (options: RenderRangeOptions, command: Command) => {
      process.exitCode = await runRenderRange(options, outputFor(command));
    });

  const sourceHelp =
    '\nThe reference is --ref <name> (an analyzed reference whose meta.json records the source video), --ref <video>, or\n' +
    'the only analyzed reference. The render is --render <video> (any already-rendered video on the same timeline) or,\n' +
    'without it, frames rendered from the Remotion project via render-range (needs `npm install` in the project).\n' +
    `Drift score: 0 (identical structure) .. 1; weights ${Object.entries(DEFAULT_WEIGHTS).map(([name, weight]) => `${name} ${weight}`).join(', ')}.\n` +
    'Exit code 3 when drift is above --threshold.';

  program
    .command('diff')
    .description('Compare one time range of the render against the reference: side-by-side grids, metrics.json and report.md')
    .requiredOption('--from <seconds>', 'range start in seconds')
    .requiredOption('--to <seconds>', 'range end in seconds (exclusive)')
    .option('--fps <fps>', 'sampling rate for the metrics and side-by-side pairs', String(DEFAULT_DIFF_FPS))
    .option('--ref <name|video>', 'analyzed reference name or reference video file')
    .option('--render <video>', 'rendered video to compare (default: render the range from the Remotion project)')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .option('--composition <id>', 'composition id when rendering from the project')
    .option('--entry <file>', 'Remotion entry point when rendering from the project')
    .option('--threshold <score>', 'drift score (0-1) above which the command exits 3', String(DEFAULT_DIFF_THRESHOLD))
    .addHelpText('after', `\nOutput: <workspace>/.bayaan/diffs/<from>-<to>@<fps>/ (grid-NN.jpg, metrics.json, report.md).${sourceHelp}`)
    .action(async (options: DiffOptions, command: Command) => {
      process.exitCode = await runDiff(options, outputFor(command));
    });

  program
    .command('check')
    .description('Whole-video coarse diff that ranks sliding windows by drift')
    .option('--window <seconds>', 'window length in seconds (windows overlap by half)', String(DEFAULT_CHECK_WINDOW))
    .option('--fps <fps>', 'sampling rate of the drift signals', String(DEFAULT_CHECK_FPS))
    .option('--top <n>', 'number of worst distinct windows to list', String(DEFAULT_CHECK_TOP))
    .option('--ref <name|video>', 'analyzed reference name or reference video file')
    .option('--render <video>', 'rendered video to compare (default: render the whole composition from the Remotion project)')
    .option('--project <dir>', 'Remotion project directory (default: current directory)')
    .option('--composition <id>', 'composition id when rendering from the project')
    .option('--entry <file>', 'Remotion entry point when rendering from the project')
    .option('--threshold <score>', 'window drift score (0-1) above which the command exits 3', String(DEFAULT_CHECK_THRESHOLD))
    .addHelpText('after', `\nOutput: <workspace>/.bayaan/diffs/check/ (metrics.json, report.md).${sourceHelp}`)
    .action(async (options: CheckOptions, command: Command) => {
      process.exitCode = await runCheck(options, outputFor(command));
    });

  return program;
}

export async function main(argv: string[] = process.argv): Promise<number> {
  const program = createProgram();
  try {
    await program.parseAsync(argv);
    return typeof process.exitCode === 'number' ? process.exitCode : ExitCode.Ok;
  } catch (error) {
    if (error instanceof CommanderError) {
      // help/version requests exit 0; commander already printed its message
      return error.exitCode === 0 ? ExitCode.Ok : ExitCode.UsageError;
    }
    const output = createOutput(program.opts<GlobalOptions>());
    const message = (error as Error).message;
    const exitCode = error instanceof BayaanError ? error.exitCode : ExitCode.UsageError;
    if (output.json) output.result({ ok: false, error: message, exitCode });
    else output.error(`bayaan: ${message}`);
    return exitCode;
  }
}

function isEntrypoint(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    return realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  process.exitCode = await main();
}

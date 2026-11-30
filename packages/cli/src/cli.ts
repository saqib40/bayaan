#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import { runAnalyze } from './commands/analyze.js';
import { runDoctor } from './commands/doctor.js';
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

export function createProgram(): Command {
  const program = new Command();
  program
    .name('bayaan')
    .description('Turn a reference video into your own Remotion video.')
    .version(VERSION)
    .option('--json', 'print machine-readable JSON output')
    .option('--verbose', 'log underlying ffmpeg/ffprobe commands to stderr')
    .exitOverride();

  program
    .command('doctor')
    .description('Check Node, ffmpeg/ffprobe and Remotion availability')
    .action(async (_options: unknown, command: Command) => {
      const output = outputFor(command);
      const exec = createExec();
      process.exitCode = await runDoctor(output, {
        resolve: { exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }) },
      });
    });

  program
    .command('zoom')
    .description('Re-extract one time range at high fps with a motion contact sheet and frame-difference strip')
    .argument('<video>', 'reference video file')
    .requiredOption('--from <seconds>', 'range start in seconds')
    .requiredOption('--to <seconds>', 'range end in seconds')
    .option('--fps <fps>', 'extraction frame rate (1-120)', '30')
    .option('--out <dir>', 'output directory (default: .bayaan/zoom/<from>-<to>@<fps>)')
    .action(async (video: string, options: ZoomOptions, command: Command) => {
      process.exitCode = await runZoom(video, options, outputFor(command));
    });

  program
    .command('analyze')
    .description('Analyze a reference video into .bayaan/reference/<name>/ (frames, scenes, beats, palette)')
    .argument('<video>', 'path to the reference video')
    .option('--fps <fps>', 'frames per second to extract', '4')
    .option('--name <name>', 'reference name (default: slug of the file name)')
    .option('--scene-threshold <score>', 'scene-change score (0-1) above which a cut is detected', '0.3')
    .action(async (video: string, options: { fps: string; name?: string; sceneThreshold: string }, command: Command) => {
      const output = outputFor(command);
      const exec = createExec();
      process.exitCode = await runAnalyze(output, video, options, {
        exec: (file, args, opts) => exec(file, args, { log: (line) => output.debug(`$ ${line}`), ...opts }),
      });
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

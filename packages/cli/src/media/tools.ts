import { BayaanError } from '../errors.js';
import type { ExecFn, ExecOptions, ExecResult } from '../ffmpeg/run.js';

/** Resolved binaries plus the executor used to run them. */
export interface MediaTools {
  ffmpeg: string;
  ffprobe: string;
  exec: ExecFn;
}

/** Arguments prepended to every ffmpeg invocation: quiet, non-interactive, overwrite outputs. */
export const FFMPEG_BASE_ARGS: readonly string[] = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y'];

function tail(text: string, lines = 8): string {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

/** Runs ffmpeg with {@link FFMPEG_BASE_ARGS} and throws a BayaanError on a non-zero exit. */
export async function runFfmpeg(
  tools: MediaTools,
  args: readonly string[],
  what: string,
  options?: Pick<ExecOptions, 'cwd'>,
): Promise<ExecResult> {
  const fullArgs = [...FFMPEG_BASE_ARGS, ...args];
  const result = await (options ? tools.exec(tools.ffmpeg, fullArgs, options) : tools.exec(tools.ffmpeg, fullArgs));
  if (result.exitCode !== 0) {
    throw new BayaanError(`ffmpeg failed while ${what} (exit ${result.exitCode}):\n${tail(result.stderr)}`);
  }
  return result;
}

/** Escapes `%` so a literal directory can be combined with an image2 sequence pattern such as `%06d.jpg`. */
export function escapeImagePattern(dir: string): string {
  return dir.replace(/%/g, '%%');
}

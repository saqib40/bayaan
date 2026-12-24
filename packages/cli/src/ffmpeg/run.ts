import { execa } from 'execa';

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  /** Invoked with the printable command line before execution (used for --verbose). */
  log?: (commandLine: string) => void;
  cwd?: string;
  /** Additional or overridden environment variables passed to the spawned process. */
  env?: Record<string, string | undefined>;
  /** Maximum runtime in milliseconds. Defaults to {@link DEFAULT_TIMEOUT_MS}. */
  timeout?: number;
  /** Maximum bytes of stdout/stderr kept in memory. Defaults to {@link DEFAULT_MAX_BUFFER_BYTES}. */
  maxBuffer?: number;
}

export type ExecFn = (file: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

/** A hung decoder or renderer must not keep the CLI alive forever. */
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** ffmpeg and ffprobe are normally quiet, but a broken file can emit a lot of diagnostics. */
export const DEFAULT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export interface SpawnOptions {
  shell: false;
  reject: false;
  windowsHide: true;
  stripFinalNewline: true;
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeout: number;
  maxBuffer: number;
  killSignal: NodeJS.Signals;
}

export type SpawnFn = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => Promise<{
  exitCode?: number;
  stdout: unknown;
  stderr: unknown;
  failed?: boolean;
  message?: string;
  timedOut?: boolean;
}>;

const SAFE_ARG = /^[\w@%+=:,./\\-]+$/;

function quoteArg(arg: string): string {
  if (arg !== '' && SAFE_ARG.test(arg)) return arg;
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Printable representation of a command, for logs only — never executed by a shell. */
export function formatCommand(file: string, args: readonly string[]): string {
  return [file, ...args].map(quoteArg).join(' ');
}

const defaultSpawn: SpawnFn = (file, args, options) => execa(file, args, options);

/**
 * Creates an executor that runs a binary with an argument array. A shell is never
 * involved, so file names containing spaces, quotes or `;` are passed verbatim.
 */
export function createExec(spawn: SpawnFn = defaultSpawn): ExecFn {
  return async (file, args, options = {}) => {
    options.log?.(formatCommand(file, args));
    const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER_BYTES;
    let result: Awaited<ReturnType<SpawnFn>>;
    try {
      result = await spawn(file, [...args], {
        shell: false,
        reject: false,
        windowsHide: true,
        stripFinalNewline: true,
        timeout,
        maxBuffer,
        killSignal: 'SIGKILL',
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      });
    } catch (error) {
      return { exitCode: -1, stdout: '', stderr: (error as Error).message };
    }
    const stdout = String(result.stdout ?? '');
    const stderr = String(result.stderr ?? '');
    if (result.timedOut) {
      const suffix = stderr.trim() ? `: ${stderr.trim()}` : '';
      return {
        exitCode: -1,
        stdout,
        stderr: `command timed out after ${timeout} ms${suffix}`,
      };
    }
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : -1;
    return {
      exitCode,
      stdout,
      stderr: exitCode === -1 && result.message ? `${stderr}${result.message}` : stderr,
    };
  };
}

export const exec: ExecFn = createExec();

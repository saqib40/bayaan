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
}

export type ExecFn = (file: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

export interface SpawnOptions {
  shell: false;
  reject: false;
  windowsHide: true;
  stripFinalNewline: true;
  cwd?: string;
}

export type SpawnFn = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => Promise<{ exitCode?: number; stdout: unknown; stderr: unknown; failed?: boolean; message?: string }>;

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
    const result = await spawn(file, [...args], {
      shell: false,
      reject: false,
      windowsHide: true,
      stripFinalNewline: true,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : -1;
    const stderr = String(result.stderr ?? '');
    return {
      exitCode,
      stdout: String(result.stdout ?? ''),
      stderr: exitCode === -1 && result.message ? `${stderr}${result.message}` : stderr,
    };
  };
}

export const exec: ExecFn = createExec();

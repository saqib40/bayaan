export interface Output {
  readonly json: boolean;
  readonly verbose: boolean;
  /** Human-readable line on stdout; suppressed in --json mode. */
  info(message: string): void;
  /** Diagnostic line on stderr; only printed with --verbose. */
  debug(message: string): void;
  /** Error line on stderr, always printed. */
  error(message: string): void;
  /** Machine-readable result on stdout; only printed in --json mode. */
  result(value: unknown): void;
}

export interface OutputStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

export function createOutput(
  options: { json?: boolean; verbose?: boolean },
  streams: OutputStreams = process,
): Output {
  const json = options.json ?? false;
  const verbose = options.verbose ?? false;
  return {
    json,
    verbose,
    info(message) {
      if (!json) streams.stdout.write(`${message}\n`);
    },
    debug(message) {
      if (verbose) streams.stderr.write(`${message}\n`);
    },
    error(message) {
      streams.stderr.write(`${message}\n`);
    },
    result(value) {
      if (json) streams.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    },
  };
}

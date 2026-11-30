import { z } from 'zod';

export const ExitCode = {
  Ok: 0,
  UsageError: 1,
  MissingDependency: 2,
  DriftAboveThreshold: 3,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

/** `--json` output of any command that fails with an error (the command's own result is not printed). */
export const errorResultSchema = z.object({
  ok: z.literal(false),
  error: z.string(),
  exitCode: z.union(Object.values(ExitCode).map((code) => z.literal(code))),
});

export class BayaanError extends Error {
  readonly exitCode: ExitCodeValue;

  constructor(message: string, exitCode: ExitCodeValue = ExitCode.UsageError, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BayaanError';
    this.exitCode = exitCode;
  }
}

export class MissingDependencyError extends BayaanError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, ExitCode.MissingDependency, options);
    this.name = 'MissingDependencyError';
  }
}

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { MissingDependencyError } from '../errors.js';

/** How to invoke the project's Remotion CLI: `command ...args <subcommand> ...`. */
export interface RemotionCli {
  command: string;
  args: string[];
  /** Directory of the resolved `@remotion/cli` package. */
  packageDir: string;
  version: string | null;
}

export interface RemotionCliLookup {
  platform: NodeJS.Platform;
  /** Node binary used to run the CLI's JavaScript entry. */
  nodePath: string;
  fileExists: (filePath: string) => boolean;
  readFile: (filePath: string) => string;
}

const defaultLookup: RemotionCliLookup = {
  platform: process.platform,
  nodePath: process.execPath,
  fileExists: (filePath) => existsSync(filePath) && statSync(filePath).isFile(),
  readFile: (filePath) => readFileSync(filePath, 'utf8'),
};

interface CliPackageJson {
  version?: string;
  bin?: string | Record<string, string>;
}

/**
 * Resolves the project's own `@remotion/cli`, walking up `node_modules` like Node does (hoisted monorepos).
 *
 * The package's JavaScript `bin` entry is run with Node instead of `node_modules/.bin/remotion` so the same
 * argument array works everywhere without a shell: on Windows the `.bin` shim is `remotion.cmd`, which Node
 * (since the CVE-2024-27980 fix) refuses to spawn unless `shell: true`.
 */
export function resolveRemotionCli(projectDir: string, overrides: Partial<RemotionCliLookup> = {}): RemotionCli {
  const lookup: RemotionCliLookup = { ...defaultLookup, ...overrides };
  const pathApi = lookup.platform === 'win32' ? path.win32 : path.posix;
  let dir = pathApi.resolve(projectDir);
  for (;;) {
    const packageDir = pathApi.join(dir, 'node_modules', '@remotion', 'cli');
    const packageJson = pathApi.join(packageDir, 'package.json');
    if (lookup.fileExists(packageJson)) {
      const pkg = JSON.parse(lookup.readFile(packageJson)) as CliPackageJson;
      const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.remotion;
      const script = bin ? pathApi.join(packageDir, bin) : undefined;
      if (script && lookup.fileExists(script)) {
        return { command: lookup.nodePath, args: [script], packageDir, version: pkg.version ?? null };
      }
    }
    const parent = pathApi.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new MissingDependencyError(
    `Remotion CLI (@remotion/cli) not found for the project in ${projectDir}. Run \`npm install\` in the project first.`,
  );
}

export interface RenderArgsOptions {
  entry: string;
  compositionId: string;
  outDir: string;
  /** Value for `--frames`, e.g. `12-14` or `0,3,6`. */
  frames: string;
  jpegQuality: number;
  verbose: boolean;
}

/** `remotion compositions` arguments; the default log level is kept because lower levels hide the table. */
export function compositionsArgs(entry: string): string[] {
  return ['compositions', entry];
}

/** `remotion render` arguments for a JPEG image sequence of the selected frames. */
export function renderArgs(options: RenderArgsOptions): string[] {
  return [
    'render',
    options.entry,
    options.compositionId,
    options.outDir,
    '--sequence',
    `--frames=${options.frames}`,
    '--image-format=jpeg',
    `--jpeg-quality=${options.jpegQuality}`,
    '--overwrite',
    `--log=${options.verbose ? 'verbose' : 'error'}`,
  ];
}

/** Parses a Remotion image-sequence file name (`element-012.jpeg`) into its composition frame number. */
export function parseSequenceFrame(fileName: string): number | undefined {
  const match = /(\d+)\.jpe?g$/i.exec(fileName);
  return match ? Number(match[1]) : undefined;
}

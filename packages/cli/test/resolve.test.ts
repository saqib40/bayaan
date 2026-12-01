import { describe, expect, it, vi } from 'vitest';
import {
  ExitCode,
  MissingDependencyError,
  findOnPath,
  resolveFfmpeg,
  resolveFfprobe,
  type ExecFn,
  type ResolveDeps,
} from '../src/index.js';
import { ensureExecutable, findBundledBinary, type ExecutableFs } from '../src/ffmpeg/resolve.js';

const FULL_FILTERS = `Filters:
  T.. = Timeline support
  ------
 ... scdet             V->V       Detect video scene change
 T.. select            V->N       Select video frames to pass in output.
 ..C scale             V->V       Scale the input video size.
 ... tile              V->V       Tile several successive frames together.
`;
const NO_TILE_FILTERS = `Filters:
  ------
 TS select            V->N       Select video frames to pass in output.
 .. scale             V->V       Scale the input video size.
`;

interface FakeBinary {
  version?: string;
  filters?: string;
  broken?: boolean;
}

function fakeDeps(binaries: Record<string, FakeBinary>, overrides: Partial<ResolveDeps> = {}) {
  const exec = vi.fn<ExecFn>(async (file, args) => {
    const binary = binaries[file];
    if (!binary || binary.broken) return { exitCode: 1, stdout: '', stderr: 'boom' };
    if (args[0] === '-version') return { exitCode: 0, stdout: `ffmpeg version ${binary.version} Copyright`, stderr: '' };
    return { exitCode: 0, stdout: binary.filters ?? '', stderr: '' };
  });
  const deps: Partial<ResolveDeps> = {
    env: {},
    findOnPath: () => undefined,
    fileExists: (p) => p in binaries,
    bundledPath: (tool) => `/bundled/${tool}`,
    makeExecutable: (p) => p,
    exec,
    ...overrides,
  };
  return { deps, exec };
}

describe('resolveFfmpeg', () => {
  it('prefers BAYAAN_FFMPEG over system and bundled binaries', async () => {
    const { deps, exec } = fakeDeps(
      { '/custom/ffmpeg': { version: '6.1' }, '/usr/bin/ffmpeg': { version: '7.0', filters: FULL_FILTERS }, '/bundled/ffmpeg': { version: '7.0.2' } },
      { env: { BAYAAN_FFMPEG: '/custom/ffmpeg' }, findOnPath: () => '/usr/bin/ffmpeg' },
    );

    await expect(resolveFfmpeg(deps)).resolves.toEqual({ path: '/custom/ffmpeg', source: 'env', version: '6.1' });
    expect(exec.mock.calls.every(([file]) => file === '/custom/ffmpeg')).toBe(true);
  });

  it('fails with a missing-dependency error when BAYAAN_FFMPEG points to a non-existent file', async () => {
    const { deps } = fakeDeps(
      { '/bundled/ffmpeg': { version: '7.0.2' } },
      { env: { BAYAAN_FFMPEG: '/nope/ffmpeg' } },
    );

    const error = await resolveFfmpeg(deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MissingDependencyError);
    expect(error).toMatchObject({ exitCode: ExitCode.MissingDependency, message: expect.stringContaining('/nope/ffmpeg') });
  });

  it('uses a system ffmpeg that has every required filter', async () => {
    const { deps } = fakeDeps(
      { '/usr/bin/ffmpeg': { version: '7.1', filters: FULL_FILTERS }, '/bundled/ffmpeg': { version: '7.0.2' } },
      { findOnPath: () => '/usr/bin/ffmpeg' },
    );

    await expect(resolveFfmpeg(deps)).resolves.toEqual({ path: '/usr/bin/ffmpeg', source: 'system', version: '7.1' });
  });

  it('falls back to the bundled ffmpeg when the system binary lacks a required filter', async () => {
    const log = vi.fn();
    const { deps } = fakeDeps(
      { '/usr/bin/ffmpeg': { version: '4.0', filters: NO_TILE_FILTERS }, '/bundled/ffmpeg': { version: '7.0.2' } },
      { findOnPath: () => '/usr/bin/ffmpeg', log },
    );

    await expect(resolveFfmpeg(deps)).resolves.toEqual({ path: '/bundled/ffmpeg', source: 'bundled', version: '7.0.2' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('tile'));
  });

  it('falls back to the bundled ffmpeg when the system binary cannot run', async () => {
    const { deps } = fakeDeps(
      { '/usr/bin/ffmpeg': { broken: true }, '/bundled/ffmpeg': { version: '7.0.2' } },
      { findOnPath: () => '/usr/bin/ffmpeg' },
    );

    await expect(resolveFfmpeg(deps)).resolves.toMatchObject({ source: 'bundled' });
  });

  it('fails with a missing-dependency error naming the platform package when no binary is available', async () => {
    const { deps } = fakeDeps({}, { bundledPath: () => undefined });

    await expect(resolveFfmpeg(deps)).rejects.toMatchObject({
      exitCode: ExitCode.MissingDependency,
      message: expect.stringContaining(`@ffmpeg-installer/${process.platform}-${process.arch}`),
    });
  });

  it('runs the bundled binary from the path returned by makeExecutable', async () => {
    const { deps } = fakeDeps(
      { '/bundled/ffmpeg': { broken: true }, '/cache/ffmpeg': { version: '4.1' } },
      { makeExecutable: () => '/cache/ffmpeg' },
    );

    await expect(resolveFfmpeg(deps)).resolves.toEqual({ path: '/cache/ffmpeg', source: 'bundled', version: '4.1' });
  });

  it('fails with a missing-dependency error when the bundled binary cannot be made executable', async () => {
    const { deps } = fakeDeps({ '/bundled/ffmpeg': { version: '4.1' } }, { makeExecutable: () => undefined });

    await expect(resolveFfmpeg(deps)).rejects.toMatchObject({
      exitCode: ExitCode.MissingDependency,
      message: expect.stringContaining('/bundled/ffmpeg'),
    });
  });
});

describe('resolveFfprobe', () => {
  it('reads BAYAAN_FFPROBE independently of BAYAAN_FFMPEG', async () => {
    const { deps } = fakeDeps(
      { '/custom/ffmpeg': { version: '6.1' }, '/bundled/ffprobe': { version: '4.0.2' } },
      { env: { BAYAAN_FFMPEG: '/custom/ffmpeg' } },
    );

    await expect(resolveFfprobe(deps)).resolves.toEqual({ path: '/bundled/ffprobe', source: 'bundled', version: '4.0.2' });
  });

  it('accepts a runnable system ffprobe without a filter check', async () => {
    const { deps, exec } = fakeDeps(
      { '/usr/bin/ffprobe': { version: '7.1' }, '/bundled/ffprobe': { version: '4.0.2' } },
      { findOnPath: () => '/usr/bin/ffprobe' },
    );

    await expect(resolveFfprobe(deps)).resolves.toMatchObject({ source: 'system', path: '/usr/bin/ffprobe' });
    expect(exec.mock.calls.map(([, args]) => args[0])).toEqual(['-version']);
  });
});

describe('findOnPath', () => {
  it('honours the case-insensitive Path variable and PATHEXT on Windows', () => {
    const exists = (p: string) => p === 'C:\\tools\\ffmpeg.EXE';
    const found = findOnPath('ffmpeg', { Path: 'C:\\Windows;"C:\\tools"', PATHEXT: '.COM;.EXE' }, 'win32', exists);

    expect(found).toBe('C:\\tools\\ffmpeg.EXE');
  });

  it('returns undefined when the binary is not on PATH', () => {
    expect(findOnPath('ffmpeg', { PATH: '/usr/bin:/bin' }, 'linux', () => false)).toBeUndefined();
  });
});

describe('findBundledBinary', () => {
  it('finds ffprobe.exe in the win32-x64 package directory', () => {
    const resolvePackageJson = vi.fn((name: string) =>
      name === '@ffprobe-installer/win32-x64' ? 'C:\\nm\\@ffprobe-installer\\win32-x64\\package.json' : undefined,
    );

    const found = findBundledBinary('ffprobe', { platform: 'win32', arch: 'x64', resolvePackageJson, fileExists: () => true });

    expect(found).toBe('C:\\nm\\@ffprobe-installer\\win32-x64\\ffprobe.exe');
  });

  it('finds ffmpeg in the darwin-arm64 package directory', () => {
    const found = findBundledBinary('ffmpeg', {
      platform: 'darwin',
      arch: 'arm64',
      resolvePackageJson: (name) => `/nm/${name}/package.json`,
      fileExists: (p) => p === '/nm/@ffmpeg-installer/darwin-arm64/ffmpeg',
    });

    expect(found).toBe('/nm/@ffmpeg-installer/darwin-arm64/ffmpeg');
  });

  it('returns undefined when no package is installed for the platform', () => {
    const found = findBundledBinary('ffmpeg', {
      platform: 'win32',
      arch: 'arm64',
      resolvePackageJson: () => undefined,
      fileExists: () => true,
    });

    expect(found).toBeUndefined();
  });
});

describe('ensureExecutable', () => {
  function fakeFs(options: { executable?: string[]; readOnly?: string[]; platform?: NodeJS.Platform }) {
    const executable = new Set(options.executable ?? []);
    const sizes = new Map<string, number>([['/nm/@ffprobe-installer/linux-x64/ffprobe', 42]]);
    const fs: ExecutableFs = {
      platform: options.platform ?? 'linux',
      cacheDir: '/home/u/.cache/bayaan/bin',
      isExecutable: (p) => executable.has(p),
      stat: (p) => ({ mode: 0o644, size: sizes.get(p) ?? 0 }),
      chmod: vi.fn((p: string) => {
        if (options.readOnly?.some((dir) => p.startsWith(dir))) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        executable.add(p);
      }),
      copy: vi.fn((from: string, to: string) => sizes.set(to, sizes.get(from) ?? 0)),
      mkdir: vi.fn(),
    };
    return fs;
  }
  const installed = '/nm/@ffprobe-installer/linux-x64/ffprobe';

  it('leaves an already executable binary untouched', () => {
    const fs = fakeFs({ executable: [installed] });

    expect(ensureExecutable(installed, fs)).toBe(installed);
    expect(fs.chmod).not.toHaveBeenCalled();
  });

  it('adds the exec bit in place when the install directory is writable', () => {
    const fs = fakeFs({});

    expect(ensureExecutable(installed, fs)).toBe(installed);
    expect(fs.chmod).toHaveBeenCalledWith(installed, 0o755);
    expect(fs.copy).not.toHaveBeenCalled();
  });

  it('copies to the per-user cache when the install directory is read-only', () => {
    const fs = fakeFs({ readOnly: ['/nm/'] });
    const cached = '/home/u/.cache/bayaan/bin/@ffprobe-installer/linux-x64/ffprobe';

    expect(ensureExecutable(installed, fs)).toBe(cached);
    expect(fs.copy).toHaveBeenCalledWith(installed, cached);
  });

  it('returns undefined when neither the install directory nor the cache is writable', () => {
    const fs = fakeFs({ readOnly: ['/nm/', '/home/u/'] });

    expect(ensureExecutable(installed, fs)).toBeUndefined();
  });

  it('does nothing on Windows, which has no exec bit', () => {
    const fs = fakeFs({ platform: 'win32' });

    expect(ensureExecutable('C:\\nm\\ffprobe.exe', fs)).toBe('C:\\nm\\ffprobe.exe');
    expect(fs.chmod).not.toHaveBeenCalled();
  });
});

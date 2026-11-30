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

  it('fails with a missing-dependency error when no binary is available', async () => {
    const { deps } = fakeDeps({}, { bundledPath: () => undefined });

    await expect(resolveFfmpeg(deps)).rejects.toMatchObject({ exitCode: ExitCode.MissingDependency });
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

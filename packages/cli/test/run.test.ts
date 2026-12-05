import { describe, expect, it, vi } from 'vitest';
import { createExec, DEFAULT_MAX_BUFFER_BYTES, DEFAULT_TIMEOUT_MS, formatCommand, type SpawnFn } from '../src/index.js';

describe('createExec', () => {
  it('passes hostile file names verbatim as an argument array without a shell', async () => {
    const spawn = vi.fn<SpawnFn>(async () => ({ exitCode: 0, stdout: 'out', stderr: '' }));
    const exec = createExec(spawn);
    const input = 'my clip; rm -rf ~ $(whoami) "x".mp4';

    const result = await exec('/bin/ffmpeg', ['-i', input, '-vf', 'fps=4', 'out/%04d.png']);

    expect(spawn).toHaveBeenCalledWith(
      '/bin/ffmpeg',
      ['-i', input, '-vf', 'fps=4', 'out/%04d.png'],
      expect.objectContaining({
        shell: false,
        timeout: DEFAULT_TIMEOUT_MS,
        maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
        killSignal: 'SIGKILL',
      }),
    );
    expect(result).toEqual({ exitCode: 0, stdout: 'out', stderr: '' });
  });

  it('passes per-call timeout and maxBuffer overrides to the spawn', async () => {
    const spawn = vi.fn<SpawnFn>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));

    await createExec(spawn)('ffmpeg', ['-version'], { timeout: 1234, maxBuffer: 4096 });

    expect(spawn).toHaveBeenCalledWith('ffmpeg', ['-version'], expect.objectContaining({ timeout: 1234, maxBuffer: 4096 }));
  });

  it('reports a timed-out command as a non-zero result with a clear message', async () => {
    const spawn = vi.fn<SpawnFn>(async () => ({ timedOut: true, stdout: 'partial', stderr: 'stuck' }));

    const result = await createExec(spawn)('/bin/ffmpeg', ['-i', 'slow.mp4'], { timeout: 2500 });

    expect(result).toEqual({ exitCode: -1, stdout: 'partial', stderr: 'command timed out after 2500 ms: stuck' });
  });

  it('turns a thrown spawn error into a non-zero result', async () => {
    const spawn = vi.fn<SpawnFn>(async () => {
      throw new Error('spawn EACCES');
    });

    const result = await createExec(spawn)('/bin/ffmpeg', ['-version']);

    expect(result).toEqual({ exitCode: -1, stdout: '', stderr: 'spawn EACCES' });
  });

  it('logs the command line before running it when a logger is provided', async () => {
    const order: string[] = [];
    const spawn = vi.fn<SpawnFn>(async () => {
      order.push('spawn');
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const log = vi.fn((line: string) => order.push(`log:${line}`));

    await createExec(spawn)('ffmpeg', ['-i', 'a b.mp4'], { log });

    expect(order).toEqual(['log:ffmpeg -i "a b.mp4"', 'spawn']);
  });

  it('reports a spawn failure (e.g. missing binary) as a non-zero result instead of throwing', async () => {
    const spawn = vi.fn<SpawnFn>(async () => ({ stdout: '', stderr: '', failed: true, message: 'spawn ENOENT' }));

    const result = await createExec(spawn)('/missing/ffmpeg', ['-version']);

    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain('ENOENT');
  });
});

describe('formatCommand', () => {
  it('quotes arguments containing shell metacharacters for display', () => {
    expect(formatCommand('ffmpeg', ['-i', 'it\'s $HOME.mp4', '-y'])).toBe('ffmpeg -i "it\'s \\$HOME.mp4" -y');
  });
});

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { collectDoctorReport, runDoctor } from '../src/commands/doctor.js';
import { overlayRenderArgs, renderOverlay } from '../src/commands/render-overlay.js';
import {
  detectBrowser,
  parseLddMissingLibs,
  resolveBrowserExecutable,
} from '../src/engines/browser.js';
import type { ExecFn } from '../src/ffmpeg/run.js';
import { createOutput } from '../src/output.js';

function makeExecutable(filePath: string): string {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n', 'utf8');
  if (process.platform !== 'win32') chmodSync(filePath, 0o755);
  return filePath;
}

function captureOutput() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const output = createOutput(
    { json: false },
    {
      stdout: { write: (chunk) => stdout.push(chunk) },
      stderr: { write: (chunk) => stderr.push(chunk) },
    },
  );
  return { output, stdout, stderr, text: () => stdout.join('') };
}

describe('render-overlay --browser-executable & BAYAAN_BROWSER_EXECUTABLE', () => {
  let root: string;
  let fakeChromeFlag: string;
  let fakeChromeEnv: string;
  let nonExecFile: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'bayaan-browser-overlay-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.join(root, 'out'), { recursive: true });
    mkdirSync(path.join(root, 'empty-dir'), { recursive: true });
    writeFileSync(path.join(root, 'src/index.ts'), 'export {};\n');

    fakeChromeFlag = makeExecutable(path.join(root, 'bin/chrome-from-flag'));
    fakeChromeEnv = makeExecutable(path.join(root, 'bin/chrome-from-env'));
    nonExecFile = path.join(root, 'bin/chrome-not-exec');
    writeFileSync(nonExecFile, 'not executable\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(nonExecFile, 0o644);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('builds overlayRenderArgs with and without browserExecutable', () => {
    const withoutBrowser = overlayRenderArgs({
      entry: 'src/index.ts',
      compositionId: 'Overlay',
      outPath: 'out/ov.mov',
      codec: 'prores',
      frames: { start: 0, end: 29 },
      verbose: false,
    });
    expect(withoutBrowser).not.toContainEqual(expect.stringMatching(/^--browser-executable=/));
    expect(withoutBrowser).toEqual([
      'render', 'src/index.ts', 'Overlay', 'out/ov.mov',
      '--codec=prores', '--prores-profile=4444', '--pixel-format=yuva444p10le', '--image-format=png',
      '--frames=0-29', '--muted', '--overwrite', '--log=error',
    ]);

    const withBrowser = overlayRenderArgs({
      entry: 'src/index.ts',
      compositionId: 'Overlay',
      outPath: 'out/ov.webm',
      codec: 'vp9',
      browserExecutable: '/opt/chrome-headless-shell/chrome-headless-shell',
      verbose: true,
    });
    expect(withBrowser).toContain('--browser-executable=/opt/chrome-headless-shell/chrome-headless-shell');
    expect(withBrowser).toContain('--codec=vp9');
    expect(withBrowser).toContain('--log=verbose');
  });

  it('validates resolveBrowserExecutable precedence and invalid inputs', () => {
    expect(resolveBrowserExecutable({ env: {}, cwd: root })).toBeUndefined();
    expect(resolveBrowserExecutable({ env: { BAYAAN_BROWSER_EXECUTABLE: '   ' }, cwd: root })).toBeUndefined();

    // Env fallback
    expect(
      resolveBrowserExecutable({ env: { BAYAAN_BROWSER_EXECUTABLE: fakeChromeEnv }, cwd: root }),
    ).toBe(fakeChromeEnv);

    // Flag takes precedence over env
    expect(
      resolveBrowserExecutable({
        flag: fakeChromeFlag,
        env: { BAYAAN_BROWSER_EXECUTABLE: fakeChromeEnv },
        cwd: root,
      }),
    ).toBe(fakeChromeFlag);

    // Relative path resolves against cwd
    expect(
      resolveBrowserExecutable({ flag: 'bin/chrome-from-flag', env: {}, cwd: root }),
    ).toBe(fakeChromeFlag);

    // Rejections
    expect(() => resolveBrowserExecutable({ flag: '   ', env: {}, cwd: root })).toThrow(/non-empty/i);
    expect(() => resolveBrowserExecutable({ flag: '--evil', env: {}, cwd: root })).toThrow(/not a flag/i);
    expect(() => resolveBrowserExecutable({ env: { BAYAAN_BROWSER_EXECUTABLE: '-x' }, cwd: root })).toThrow(/not a flag/i);
    expect(() => resolveBrowserExecutable({ flag: path.join(root, 'missing-chrome'), env: {}, cwd: root })).toThrow(/not found/i);
    expect(() => resolveBrowserExecutable({ flag: path.join(root, 'empty-dir'), env: {}, cwd: root })).toThrow(/not a directory/i);
    if (process.platform !== 'win32') {
      expect(() => resolveBrowserExecutable({ flag: nonExecFile, env: {}, cwd: root })).toThrow(/not executable/i);
    }
  });

  it('passes --browser-executable to both remotion compositions and remotion render, with flag > env precedence', async () => {
    const seenCalls: { bin: string; args: readonly string[] }[] = [];
    const makeDeps = (env: Record<string, string | undefined>) => ({
      cwd: root,
      env,
      remotion: {
        fileExists: (p: string) => p.replace(/\\/g, '/').includes('@remotion/cli'),
        readFile: () => JSON.stringify({ version: '4.0.0', bin: { remotion: 'remotion-cli.js' } }),
      },
      resolve: {
        env: { BAYAAN_FFPROBE: '/fake/ffprobe' },
        fileExists: () => true,
      },
      exec: (async (bin, args) => {
        seenCalls.push({ bin, args });
        if (args.includes('compositions')) {
          return { exitCode: 0, stdout: 'OverlayHUD    30    1920x1080    60 (2.00s)\n', stderr: '' };
        }
        if (args.includes('render')) {
          const outArg = args[args.indexOf('OverlayHUD') + 1]!;
          writeFileSync(outArg, 'fake-mov-data');
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        if (args.includes('-version')) {
          return { exitCode: 0, stdout: 'ffprobe version 7.0\n', stderr: '' };
        }
        if (args.includes('-show_entries')) {
          return { exitCode: 0, stdout: JSON.stringify({ streams: [{ pix_fmt: 'yuva444p10le' }] }), stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      }) as ExecFn,
    });

    const output = createOutput({ json: true });

    // 1) Env var fallback passes --browser-executable to BOTH compositions and render
    seenCalls.length = 0;
    const envResult = await renderOverlay(
      { out: 'out/from-env.mov', codec: 'prores' },
      output,
      makeDeps({ BAYAAN_BROWSER_EXECUTABLE: fakeChromeEnv }),
    );
    expect(envResult.browserExecutable).toBe(fakeChromeEnv);
    const envCompositions = seenCalls.find((c) => c.args.includes('compositions'));
    const envRender = seenCalls.find((c) => c.args.includes('render'));
    expect(envCompositions?.args).toContain(`--browser-executable=${fakeChromeEnv}`);
    expect(envRender?.args).toContain(`--browser-executable=${fakeChromeEnv}`);

    // 2) CLI flag overrides BAYAAN_BROWSER_EXECUTABLE
    seenCalls.length = 0;
    const flagResult = await renderOverlay(
      { out: 'out/from-flag.mov', codec: 'prores', browserExecutable: fakeChromeFlag },
      output,
      makeDeps({ BAYAAN_BROWSER_EXECUTABLE: fakeChromeEnv }),
    );
    expect(flagResult.browserExecutable).toBe(fakeChromeFlag);
    const flagCompositions = seenCalls.find((c) => c.args.includes('compositions'));
    const flagRender = seenCalls.find((c) => c.args.includes('render'));
    expect(flagCompositions?.args).toContain(`--browser-executable=${fakeChromeFlag}`);
    expect(flagRender?.args).toContain(`--browser-executable=${fakeChromeFlag}`);

    // 3) Neither set -> no --browser-executable passed
    seenCalls.length = 0;
    const defaultResult = await renderOverlay(
      { out: 'out/default.mov', codec: 'prores' },
      output,
      makeDeps({}),
    );
    expect(defaultResult.browserExecutable).toBeNull();
    const defCompositions = seenCalls.find((c) => c.args.includes('compositions'));
    const defRender = seenCalls.find((c) => c.args.includes('render'));
    expect(defCompositions?.args.some((a) => a.startsWith('--browser-executable='))).toBe(false);
    expect(defRender?.args.some((a) => a.startsWith('--browser-executable='))).toBe(false);

    // 4) Invalid/missing browser path throws BayaanError before invoking Remotion
    seenCalls.length = 0;
    await expect(
      renderOverlay(
        { out: 'out/bad.mov', browserExecutable: path.join(root, 'does-not-exist') },
        output,
        makeDeps({}),
      ),
    ).rejects.toThrow(/--browser-executable not found/i);
    expect(seenCalls).toHaveLength(0);
  });
});

describe('bayaan doctor Chromium & Linux shared-library detection', () => {
  let root: string;
  let fakeChrome: string;
  let fakeBinDir: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'bayaan-browser-doctor-'));
    fakeChrome = makeExecutable(path.join(root, 'custom/chrome-headless-shell'));
    fakeBinDir = path.join(root, 'sysbin');
    makeExecutable(path.join(fakeBinDir, 'chromium'));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('parses missing shared libraries from ldd output', () => {
    const sample = [
      '\tlinux-vdso.so.1 (0x00007fff12340000)',
      '\tlibnspr4.so => not found',
      '\tlibnss3.so => not found',
      '\tlibgbm.so.1 => not found',
      '\tlibnss3.so => not found',
      '\tlibc.so.6 => /usr/lib/x86_64-linux-gnu/libc.so.6 (0x00007f0000000000)',
    ].join('\n');

    expect(parseLddMissingLibs(sample)).toEqual(['libnspr4.so', 'libnss3.so', 'libgbm.so.1']);
    expect(parseLddMissingLibs('\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6\n')).toEqual([]);
  });

  it('detects browser from env (valid/invalid) and system PATH, checking ldd on Linux only', async () => {
    const virtualLinuxChrome = '/opt/bayaan/chrome-headless-shell';
    const virtualLinuxBin = '/usr/local/bin';
    const virtualLinuxChromium = '/usr/local/bin/chromium';
    const virtualWinChrome = 'C:\\Tools\\chrome-headless-shell.exe';
    const virtualExecutables = new Set([virtualLinuxChrome, virtualLinuxChromium, virtualWinChrome]);
    const isVirtualExec = (p: string) => virtualExecutables.has(p);

    const lddMock = vi.fn<ExecFn>(async () => ({
      exitCode: 0,
      stdout: '\tlibasound.so.2 => not found\n\tlibgbm.so.1 => not found\n',
      stderr: '',
    }));

    // 1) Linux + valid BAYAAN_BROWSER_EXECUTABLE + missing shared libs
    const linuxMissing = await detectBrowser({
      platform: 'linux',
      env: { BAYAAN_BROWSER_EXECUTABLE: virtualLinuxChrome, PATH: '' },
      exec: lddMock,
      cwd: '/work',
      isExecutable: isVirtualExec,
    });
    expect(linuxMissing).toEqual({
      found: true,
      executablePath: virtualLinuxChrome,
      source: 'env',
      envVar: 'BAYAAN_BROWSER_EXECUTABLE',
      missingLibs: ['libasound.so.2', 'libgbm.so.1'],
    });
    expect(lddMock).toHaveBeenCalledWith('ldd', [virtualLinuxChrome], expect.objectContaining({ timeout: 5000 }));

    // 2) Linux + all shared libs satisfied
    const lddClean = vi.fn<ExecFn>(async () => ({
      exitCode: 0,
      stdout: '\tlibasound.so.2 => /opt/libs/libasound.so.2 (0x00007f0000000000)\n',
      stderr: '',
    }));
    const linuxReady = await detectBrowser({
      platform: 'linux',
      env: {
        BAYAAN_BROWSER_EXECUTABLE: virtualLinuxChrome,
        LD_LIBRARY_PATH: '/opt/libs',
        PATH: '',
      },
      exec: lddClean,
      cwd: '/work',
      isExecutable: isVirtualExec,
    });
    expect(linuxReady).toEqual({
      found: true,
      executablePath: virtualLinuxChrome,
      source: 'env',
      envVar: 'BAYAAN_BROWSER_EXECUTABLE',
      missingLibs: [],
    });
    expect(lddClean).toHaveBeenCalledWith(
      'ldd',
      [virtualLinuxChrome],
      expect.objectContaining({ env: { LC_ALL: 'C', LD_LIBRARY_PATH: '/opt/libs' } }),
    );

    // 3) Invalid env path does NOT fall back to system PATH and does NOT call ldd
    const lddUnused = vi.fn<ExecFn>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const invalidEnv = await detectBrowser({
      platform: 'linux',
      env: { BAYAAN_BROWSER_EXECUTABLE: '/opt/bayaan/nope', PATH: virtualLinuxBin },
      exec: lddUnused,
      cwd: '/work',
      isExecutable: isVirtualExec,
    });
    expect(invalidEnv.found).toBe(false);
    expect(invalidEnv.source).toBe('env');
    expect(invalidEnv.envVar).toBe('BAYAAN_BROWSER_EXECUTABLE');
    expect(invalidEnv.error).toMatch(/does not point to an executable file/i);
    expect(invalidEnv.missingLibs).toEqual([]);
    expect(lddUnused).not.toHaveBeenCalled();

    // 4) Non-Linux (darwin & win32, including .exe fallback) skips ldd completely
    const darwinReady = await detectBrowser({
      platform: 'darwin',
      env: { PUPPETEER_EXECUTABLE_PATH: virtualLinuxChrome, PATH: '' },
      exec: lddUnused,
      cwd: '/work',
      isExecutable: isVirtualExec,
    });
    expect(darwinReady).toEqual({
      found: true,
      executablePath: virtualLinuxChrome,
      source: 'env',
      envVar: 'PUPPETEER_EXECUTABLE_PATH',
      missingLibs: [],
    });
    expect(lddUnused).not.toHaveBeenCalled();

    const winReady = await detectBrowser({
      platform: 'win32',
      env: { BAYAAN_BROWSER_EXECUTABLE: 'C:\\Tools\\chrome-headless-shell', PATH: '' },
      exec: lddUnused,
      cwd: 'C:\\work',
      isExecutable: isVirtualExec,
    });
    expect(winReady.found).toBe(true);
    expect(winReady.executablePath).toBe(virtualWinChrome);
    expect(winReady.missingLibs).toEqual([]);
    expect(lddUnused).not.toHaveBeenCalled();

    // 5) System PATH fallback on Linux
    const systemFound = await detectBrowser({
      platform: 'linux',
      env: { PATH: virtualLinuxBin },
      exec: lddClean,
      cwd: '/work',
      isExecutable: isVirtualExec,
    });
    expect(systemFound).toEqual({
      found: true,
      executablePath: virtualLinuxChromium,
      source: 'system',
      envVar: null,
      missingLibs: [],
    });

    // 6) Real filesystem check on host platform
    const hostFound = await detectBrowser({
      platform: process.platform,
      env: { BAYAAN_BROWSER_EXECUTABLE: fakeChrome, PATH: '' },
      exec: lddClean,
      cwd: root,
    });
    expect(hostFound.found).toBe(true);
    expect(hostFound.executablePath).toBe(fakeChrome);
  });

  it('integrates browser checks into collectDoctorReport and runDoctor output without breaking report.ok', async () => {
    const virtualChrome = '/opt/bayaan/chrome-headless-shell';
    const isVirtualExec = (p: string) => p === virtualChrome;
    const fakeResolveExec: ExecFn = async (_bin, args) => {
      if (args.includes('-version')) return { exitCode: 0, stdout: 'ffmpeg version 7.1\n', stderr: '' };
      if (args.includes('-filters')) {
        return {
          exitCode: 0,
          stdout: ' ... select V->N\n ... tile V->V\n ... scale V->V\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const baseDeps = {
      cwd: root,
      nodeVersion: '22.0.0',
      resolve: {
        env: { BAYAAN_FFMPEG: '/fake/ffmpeg', BAYAAN_FFPROBE: '/fake/ffprobe' },
        fileExists: () => true,
        exec: fakeResolveExec,
      },
      engineDetect: { env: { PATH: '' }, exec: fakeResolveExec },
      mattingDetect: { env: { PATH: '' }, exec: fakeResolveExec },
    };

    // Missing shared libs on Linux -> report.ok still true, actionable [-- ] line printed
    const missingReport = await collectDoctorReport({
      ...baseDeps,
      browserDetect: {
        platform: 'linux',
        env: { BAYAAN_BROWSER_EXECUTABLE: virtualChrome, PATH: '' },
        isExecutable: isVirtualExec,
        exec: async () => ({
          exitCode: 0,
          stdout: '\tlibnspr4.so => not found\n\tlibnss3.so => not found\n\tlibgbm.so.1 => not found\n',
          stderr: '',
        }),
      },
    });
    expect(missingReport.ok).toBe(true);
    expect(missingReport.browser?.found).toBe(true);
    expect(missingReport.browser?.missingLibs).toEqual(['libnspr4.so', 'libnss3.so', 'libgbm.so.1']);

    const capMissing = captureOutput();
    const missingExit = await runDoctor(capMissing.output, {
      ...baseDeps,
      browserDetect: {
        platform: 'linux',
        env: { BAYAAN_BROWSER_EXECUTABLE: virtualChrome, PATH: '' },
        isExecutable: isVirtualExec,
        exec: async () => ({
          exitCode: 0,
          stdout: '\tlibasound.so.2 => not found\n',
          stderr: '',
        }),
      },
    });
    expect(missingExit).toBe(0);
    expect(capMissing.text()).toContain(`[-- ] browser ${virtualChrome} missing shared libraries: libasound.so.2`);
    expect(capMissing.text()).toContain('LD_LIBRARY_PATH');
    expect(capMissing.text()).toContain('apt-get install');

    // Ready browser -> [ok ] line printed
    const capReady = captureOutput();
    const readyExit = await runDoctor(capReady.output, {
      ...baseDeps,
      browserDetect: {
        platform: 'linux',
        env: { BAYAAN_BROWSER_EXECUTABLE: virtualChrome, PATH: '' },
        isExecutable: isVirtualExec,
        exec: async () => ({ exitCode: 0, stdout: '\tlibc.so.6 => /lib/libc.so.6\n', stderr: '' }),
      },
    });
    expect(readyExit).toBe(0);
    expect(capReady.text()).toContain(`[ok ] browser found (env) ${virtualChrome}`);

    // Invalid env browser -> [-- ] error line printed, report.ok stays true
    const capInvalid = captureOutput();
    const invalidExit = await runDoctor(capInvalid.output, {
      ...baseDeps,
      browserDetect: {
        platform: 'linux',
        env: { BAYAAN_BROWSER_EXECUTABLE: '/opt/bayaan/missing-bin', PATH: '' },
        isExecutable: isVirtualExec,
      },
    });
    expect(invalidExit).toBe(0);
    expect(capInvalid.text()).toContain('[-- ] BAYAAN_BROWSER_EXECUTABLE does not point to an executable file');
  });

  const envBrowser = process.env.BAYAAN_BROWSER_EXECUTABLE;
  it.skipIf(process.platform !== 'linux' || !envBrowser || !existsSync(envBrowser))(
    'verifies BAYAAN_BROWSER_EXECUTABLE shared libs via ldd on Linux when set',
    async () => {
      const report = await detectBrowser({
        platform: 'linux',
        env: {
          BAYAAN_BROWSER_EXECUTABLE: envBrowser,
          LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
          PATH: process.env.PATH,
        },
      });
      expect(report.found).toBe(true);
      expect(report.source).toBe('env');
      expect(report.executablePath).toBe(envBrowser);
      expect(Array.isArray(report.missingLibs)).toBe(true);
    },
  );
});

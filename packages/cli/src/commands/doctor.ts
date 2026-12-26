import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { z } from 'zod';
import { checkRemotionVersions, versionMismatchSchema } from '../audit/remotion-versions.js';
import { detectBrowser, browserReportSchema, type BrowserDetectDeps } from '../engines/browser.js';
import { detectEngines, enginesReportSchema, type EngineDetectDeps } from '../engines/detect.js';
import { detectMattingCapabilities, mattingReportSchema, type MattingDetectDeps } from '../matting/rvm.js';
import { inspectSttReadiness, sttReadinessSchema } from '../stt/env.js';
import { ExitCode, type ExitCodeValue } from '../errors.js';
import {
  OPTIONAL_FILTERS,
  REQUIRED_FILTERS,
  checkFilters,
  resolveBinary,
  type ResolveDeps,
  type ToolName,
} from '../ffmpeg/resolve.js';
import type { Output } from '../output.js';

export const MIN_NODE_MAJOR = 20;

const toolSchema = z.object({
  ok: z.boolean(),
  path: z.string().nullable(),
  source: z.enum(['env', 'system', 'bundled']).nullable(),
  version: z.string().nullable(),
  error: z.string().optional(),
});

export const doctorReportSchema = z.object({
  ok: z.boolean(),
  node: z.object({ version: z.string(), ok: z.boolean(), required: z.string() }),
  ffmpeg: toolSchema,
  ffprobe: toolSchema,
  filters: z.object({
    required: z.record(z.string(), z.boolean()),
    optional: z.record(z.string(), z.boolean()),
  }),
  remotion: z.object({
    found: z.boolean(),
    version: z.string().nullable(),
    mismatches: z.array(versionMismatchSchema).optional(),
  }),
  stt: sttReadinessSchema.optional(),
  engines: enginesReportSchema.optional(),
  matting: mattingReportSchema.optional(),
  browser: browserReportSchema.optional(),
});

export type DoctorReport = z.infer<typeof doctorReportSchema>;
type ToolReport = z.infer<typeof toolSchema>;

export interface DoctorDeps {
  cwd: string;
  nodeVersion: string;
  resolve: Partial<ResolveDeps>;
  engineDetect?: Partial<EngineDetectDeps>;
  mattingDetect?: Partial<MattingDetectDeps>;
  browserDetect?: Partial<BrowserDetectDeps>;
}

async function inspectTool(tool: ToolName, deps: Partial<ResolveDeps>): Promise<ToolReport> {
  try {
    const resolved = await resolveBinary(tool, deps);
    return { ok: true, ...resolved };
  } catch (error) {
    return { ok: false, path: null, source: null, version: null, error: (error as Error).message };
  }
}

function findRemotion(cwd: string): DoctorReport['remotion'] {
  try {
    const require = createRequire(path.join(cwd, 'noop.js'));
    const entry = require.resolve('remotion');
    let dir = path.dirname(entry);
    while (dir !== path.dirname(dir)) {
      try {
        const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
        if (pkg.name === 'remotion') return { found: true, version: pkg.version ?? null };
      } catch {
        // keep walking up
      }
      dir = path.dirname(dir);
    }
    return { found: true, version: null };
  } catch {
    return { found: false, version: null };
  }
}

export async function collectDoctorReport(overrides: Partial<DoctorDeps> = {}): Promise<DoctorReport> {
  const deps: DoctorDeps = { cwd: process.cwd(), nodeVersion: process.versions.node, resolve: {}, ...overrides };
  const nodeMajor = Number(deps.nodeVersion.split('.')[0]);
  const node = { version: deps.nodeVersion, ok: nodeMajor >= MIN_NODE_MAJOR, required: `>=${MIN_NODE_MAJOR}` };

  const engineDeps: Partial<EngineDetectDeps> = {
    ...(deps.resolve.exec ? { exec: deps.resolve.exec } : {}),
    ...(deps.resolve.env ? { env: deps.resolve.env } : {}),
    ...deps.engineDetect,
  };
  const mattingDeps: Partial<MattingDetectDeps> = {
    ...(deps.resolve.exec ? { exec: deps.resolve.exec } : {}),
    ...(deps.resolve.env ? { env: deps.resolve.env } : {}),
    ...deps.mattingDetect,
  };
  const browserDeps: Partial<BrowserDetectDeps> = {
    cwd: deps.cwd,
    ...(deps.resolve.exec ? { exec: deps.resolve.exec } : {}),
    ...(deps.resolve.env ? { env: deps.resolve.env } : {}),
    ...deps.browserDetect,
  };
  const [ffmpeg, ffprobe, engines, matting, browser] = await Promise.all([
    inspectTool('ffmpeg', deps.resolve),
    inspectTool('ffprobe', deps.resolve),
    detectEngines(engineDeps),
    detectMattingCapabilities(mattingDeps),
    detectBrowser(browserDeps),
  ]);

  const available: Record<string, boolean> = ffmpeg.path
    ? await checkFilters(ffmpeg.path, deps.resolve.exec)
    : {};
  const pick = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, available[name] ?? false]));
  const filters = { required: pick(REQUIRED_FILTERS), optional: pick(OPTIONAL_FILTERS) };
  const filtersOk = Object.values(filters.required).every(Boolean);

  const remotionInfo = findRemotion(deps.cwd);
  const versionCheck = checkRemotionVersions(deps.cwd);
  const stt = inspectSttReadiness(deps.cwd);
  return doctorReportSchema.parse({
    ok: node.ok && ffmpeg.ok && ffprobe.ok && filtersOk,
    node,
    ffmpeg,
    ffprobe,
    filters,
    remotion: {
      ...remotionInfo,
      mismatches: versionCheck.mismatches,
    },
    stt,
    engines,
    matting,
    browser,
  });
}

function mark(ok: boolean): string {
  return ok ? 'ok ' : 'ERR';
}

function describeTool(name: string, tool: ToolReport): string {
  if (!tool.ok) return `[ERR] ${name}: ${tool.error ?? 'not found'}`;
  return `[ok ] ${name} ${tool.version} (${tool.source}) ${tool.path}`;
}

/** The bundled ffmpeg is a 2018 build; warn when it is decoding untrusted reference media. */
function warnBundledVersion(name: 'ffmpeg' | 'ffprobe', tool: ToolReport, output: Output): void {
  if (tool.source !== 'bundled' || !tool.version) return;
  const match = /^[nv]?(\d+)\./i.exec(tool.version);
  const major = match ? Number.parseInt(match[1] as string, 10) : NaN;
  // Treat snapshot/git tags (e.g. "N-92718-g..." on Linux/Windows static builds) as old bundled builds too.
  if (Number.isFinite(major) && major >= 6) return;
  const env = name === 'ffmpeg' ? 'BAYAAN_FFMPEG' : 'BAYAAN_FFPROBE';
  output.error(
    `warning: using bundled ${name} ${tool.version} (old). Prefer a current system ${name} for untrusted media, or set ${env}.`,
  );
}

export function exitCodeFor(report: DoctorReport): ExitCodeValue {
  return report.ok ? ExitCode.Ok : ExitCode.MissingDependency;
}

export async function runDoctor(output: Output, overrides: Partial<DoctorDeps> = {}): Promise<ExitCodeValue> {
  const report = await collectDoctorReport({
    ...overrides,
    resolve: { log: (message) => output.debug(message), ...overrides.resolve },
  });

  output.result(report);
  output.info(`[${mark(report.node.ok)}] node ${report.node.version} (requires ${report.node.required})`);
  output.info(describeTool('ffmpeg', report.ffmpeg));
  output.info(describeTool('ffprobe', report.ffprobe));
  warnBundledVersion('ffmpeg', report.ffmpeg, output);
  warnBundledVersion('ffprobe', report.ffprobe, output);
  for (const [name, ok] of Object.entries(report.filters.required)) {
    output.info(`[${mark(ok)}] filter ${name} (required)`);
  }
  const gradeFilters = new Set(['lut3d', 'vignette', 'noise', 'eq', 'blend']);
  const matteFilters = new Set(['colorkey', 'lumakey', 'alphamerge', 'alphaextract', 'despill', 'scale2ref']);
  for (const [name, ok] of Object.entries(report.filters.optional)) {
    const note =
      name === 'drawtext' && !ok
        ? process.platform === 'darwin'
          ? ' (optional — fallback bitmap labels active; install `ffmpeg-full` for native drawtext)'
          : ' (optional — fallback bitmap labels active)'
        : gradeFilters.has(name)
          ? ' (optional — used by `bayaan grade`)'
          : name === 'xfade'
            ? ' (optional — smooth transitions in `bayaan composite`)'
            : matteFilters.has(name)
              ? ' (optional — used by `bayaan cutout` / luma matte compositing)'
              : ' (optional)';
    output.info(`[${ok ? 'ok ' : '-- '}] filter ${name}${note}`);
  }
  output.info(
    report.remotion.found
      ? `[ok ] remotion ${report.remotion.version ?? ''} found in project`.replace('  ', ' ')
      : '[-- ] remotion not found in this project (needed later for `bayaan new` / `render-range`)',
  );
  for (const mismatch of report.remotion.mismatches ?? []) {
    output.error(
      `warning: ${mismatch.pkg} (${mismatch.version} in ${mismatch.location}) does not match remotion ${mismatch.expected}.`,
    );
  }
  if (report.stt) {
    output.info(
      report.stt.whisperCli.found
        ? `[ok ] whisper-cli found (${report.stt.whisperCli.path})`
        : '[-- ] whisper-cli not found (optional local STT: `brew install whisper-cpp`)',
    );
    for (const [envVar, isSet] of Object.entries(report.stt.keys)) {
      output.info(`[${isSet ? 'ok ' : '-- '}] ${envVar} ${isSet ? 'set' : 'unset'}`);
    }
    if (report.stt.customCmdSet) {
      output.info('[ok ] BAYAAN_STT_CUSTOM_CMD set');
    }
  }
  if (report.engines) {
    output.info(
      report.engines.melt.found
        ? `[ok ] melt ${report.engines.melt.version ?? ''} found (${report.engines.melt.path})`.replace('  ', ' ')
        : '[-- ] melt not found (optional Tier 1 MLT render backend for `bayaan composite --engine melt`)',
    );
    output.info(
      report.engines.kdenlive.found
        ? `[ok ] kdenlive ${report.engines.kdenlive.version ?? ''} found (${report.engines.kdenlive.path})`.replace('  ', ' ')
        : '[-- ] kdenlive not found (optional GUI NLE for `.kdenlive` / `.otio` exports)',
    );
    if (report.engines.blender) {
      const blenderEnv = overrides.engineDetect?.env?.BAYAAN_BLENDER?.trim()
        ?? overrides.resolve?.env?.BAYAAN_BLENDER?.trim()
        ?? process.env.BAYAAN_BLENDER?.trim();
      output.info(
        report.engines.blender.found
          ? `[ok ] blender ${report.engines.blender.version ?? ''} found (${report.engines.blender.path})`.replace('  ', ' ')
          : blenderEnv
            ? `[-- ] BAYAAN_BLENDER invalid or not executable (${blenderEnv})`
            : '[-- ] blender not found (optional Tier 3 3D VFX & filmic compositor for `bayaan vfx render`)',
      );
    }
  }
  if (report.matting) {
    output.info(
      report.matting.customCmdSet
        ? report.matting.customCmdError
          ? `[-- ] BAYAAN_MATTE_CMD invalid (${report.matting.customCmdError})`
          : '[ok ] BAYAAN_MATTE_CMD set (custom Tier 2 subject matting pipeline)'
        : '[-- ] BAYAAN_MATTE_CMD unset (optional custom matting binary for `bayaan cutout`)',
    );
    const rvmLine = report.matting.rvmModelFound
      ? report.matting.onnxRuntimeReady
        ? `[ok ] RVM ONNX ready (${report.matting.rvmModelPath} via ${report.matting.pythonPath})`
        : !report.matting.pythonPath
          ? `[-- ] BAYAAN_RVM_MODEL found (${report.matting.rvmModelPath}) but Python 3 not found on PATH or BAYAAN_PYTHON`
          : `[-- ] BAYAAN_RVM_MODEL found (${report.matting.rvmModelPath}) but onnxruntime/numpy not importable by ${report.matting.pythonPath}`
      : report.matting.rvmModelPath
        ? `[-- ] BAYAAN_RVM_MODEL invalid or not found (${report.matting.rvmModelPath}; must be an existing .onnx file)`
        : '[-- ] BAYAAN_RVM_MODEL unset (optional Tier 2 neural matting via Robust Video Matting ONNX)';
    output.info(rvmLine);
  }
  if (report.browser) {
    const browserLine = report.browser.found
      ? report.browser.missingLibs.length > 0
        ? `[-- ] browser ${report.browser.executablePath} missing shared libraries: ${report.browser.missingLibs.join(', ')} ` +
          '(set LD_LIBRARY_PATH or install system Chromium libraries via apt-get install / brew)'
        : `[ok ] browser found (${report.browser.source}) ${report.browser.executablePath}`
      : report.browser.error
        ? `[-- ] ${report.browser.error}`
        : '[-- ] browser not found (optional — Remotion downloads headless Chromium automatically, or set BAYAAN_BROWSER_EXECUTABLE)';
    output.info(browserLine);
  }
  output.info(report.ok ? 'All required dependencies are available.' : 'Some required dependencies are missing.');
  return exitCodeFor(report);
}

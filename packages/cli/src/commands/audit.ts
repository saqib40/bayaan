import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { auditAudioLicenses } from '../audio/licenses.js';
import { compareCaptionsToTranscript, loadProjectCaptionCues } from '../audit/caption-check.js';
import { checkRemotionVersions, remotionVersionCheckSchema } from '../audit/remotion-versions.js';
import { scanProjectMedia, type MediaUsage } from '../audit/tsx-scan.js';
import { ExitCode, type ExitCodeValue } from '../errors.js';
import { resolveFfprobe, type ResolveDeps } from '../ffmpeg/resolve.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';
import { roundSeconds } from '../media/time.js';
import type { Output } from '../output.js';
import { transcriptSchema } from '../stt/transcript.js';
import { transcribeMedia } from './transcribe.js';

export const auditFindingSchema = z.object({
  severity: z.enum(['error', 'warning']),
  code: z.enum([
    'asset-missing',
    'eof-overflow',
    'audio-truncated',
    'reference-audio',
    'audio-license-missing',
    'audio-license-stale',
    'duplicate-clip',
    'audio-overlap',
    'remotion-version-mismatch',
    'caption-mismatch',
    'caption-clipped',
  ]),
  message: z.string(),
  file: z.string().optional(),
  line: z.number().int().optional(),
  asset: z.string().optional(),
});

export const auditResultSchema = z.object({
  ok: z.boolean(),
  project: z.string(),
  fps: z.number(),
  scannedUsages: z.number().int(),
  remotionVersions: remotionVersionCheckSchema,
  findings: z.array(auditFindingSchema),
  summary: z.object({ errors: z.number().int(), warnings: z.number().int() }),
});

export type AuditFinding = z.infer<typeof auditFindingSchema>;
export type AuditResult = z.infer<typeof auditResultSchema>;

export interface AuditOptions {
  checkCaptions?: string;
  provider?: string;
}

export interface AuditDeps {
  cwd: string;
  exec: ExecFn;
  resolve: Partial<ResolveDeps>;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
}

const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;

async function probeDuration(ffprobe: string, exec: ExecFn, file: string): Promise<number | null> {
  const res = await exec(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=duration',
    '-of', 'json',
    file,
  ]);
  if (res.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(res.stdout) as { format?: { duration?: string }; streams?: { duration?: string }[] };
    const candidates = [parsed.format?.duration, ...(parsed.streams?.map((s) => s.duration) ?? [])]
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n) && n > 0);
    return candidates[0] !== undefined ? roundSeconds(candidates[0]) : null;
  } catch {
    return null;
  }
}

/**
 * Runs pre-render checks on a Remotion project:
 * - Remotion `@remotion/*` dependency version alignment
 * - Missing `staticFile(...)` media assets
 * - Imported reference audio and missing or stale music licenses
 * - Video/audio EOF overflow (`startFrom + duration * playbackRate > mediaDuration`) and VO truncation
 * - Duplicate video clip reuse across distinct `<Sequence>` blocks
 * - Overlapping unmuted source-audio windows across nearby/simultaneous sequences
 */
export async function auditProject(
  dir = '.',
  overrides: Partial<AuditDeps> = {},
  options: AuditOptions = {},
): Promise<AuditResult> {
  const deps: AuditDeps = { cwd: process.cwd(), exec: createExec(), resolve: {}, ...overrides };
  const projectDir = path.resolve(deps.cwd, dir);
  const findings: AuditFinding[] = [];

  const remotionVersions = checkRemotionVersions(projectDir);
  for (const mismatch of remotionVersions.mismatches) {
    findings.push({
      severity: 'error',
      code: 'remotion-version-mismatch',
      message: `${mismatch.pkg} is ${mismatch.version} (${mismatch.location}) but remotion is ${mismatch.expected}; pin matching versions.`,
    });
  }

  const { fps, usages, audioImports } = scanProjectMedia(projectDir);
  findings.push(...await auditAudioLicenses(projectDir, audioImports));
  const durationCache = new Map<string, number | null>();
  let ffprobePath: string | null = null;
  if (usages.length > 0) {
    try {
      const resolved = await resolveFfprobe({ exec: deps.exec, ...deps.resolve });
      ffprobePath = resolved.path;
    } catch {
      ffprobePath = null;
    }
  }

  const byVideoAsset = new Map<string, MediaUsage[]>();
  const unmutedWindows: { usage: MediaUsage; tlStart: number; tlEnd: number; srcStart: number; srcEnd: number }[] = [];

  for (const usage of usages) {
    const assetPath = path.join(projectDir, 'public', ...usage.asset.split('/'));
    if (!existsSync(assetPath)) {
      findings.push({
        severity: 'error',
        code: 'asset-missing',
        file: usage.file,
        line: usage.line,
        asset: usage.asset,
        message: `${usage.file}:${usage.line} references missing asset public/${usage.asset}.`,
      });
      continue;
    }

    let mediaDuration: number | null = null;
    if (ffprobePath) {
      if (!durationCache.has(assetPath)) {
        durationCache.set(assetPath, await probeDuration(ffprobePath, deps.exec, assetPath));
      }
      mediaDuration = durationCache.get(assetPath) ?? null;
    }

    if (mediaDuration !== null && usage.sequenceDurationFrames !== null && !usage.loop) {
      const startSec = usage.startFromFrames / fps;
      const slotSec = usage.sequenceDurationFrames / fps;
      const neededSrcSec = slotSec * usage.playbackRate;
      const availableSec = mediaDuration - startSec;
      if (neededSrcSec > availableSec + 0.05) {
        const over = roundSeconds(neededSrcSec - availableSec, 2);
        findings.push({
          severity: 'error',
          code: 'eof-overflow',
          file: usage.file,
          line: usage.line,
          asset: usage.asset,
          message:
            `${usage.file}:${usage.line} ${usage.asset} overflows EOF by ${over}s ` +
            `(startFrom ${roundSeconds(startSec, 2)}s + need ${roundSeconds(neededSrcSec, 2)}s > duration ${mediaDuration.toFixed(2)}s).`,
        });
      } else if (usage.tag === 'Audio' && availableSec > neededSrcSec + 0.25) {
        const cut = roundSeconds(availableSec - neededSrcSec, 2);
        findings.push({
          severity: 'warning',
          code: 'audio-truncated',
          file: usage.file,
          line: usage.line,
          asset: usage.asset,
          message:
            `${usage.file}:${usage.line} ${usage.asset} is truncated by ${cut}s ` +
            `(audio ${roundSeconds(availableSec, 2)}s > sequence ${roundSeconds(neededSrcSec, 2)}s).`,
        });
      }
    }

    if ((usage.tag === 'Video' || usage.tag === 'OffthreadVideo') && VIDEO_EXT.test(usage.asset)) {
      const list = byVideoAsset.get(usage.asset) ?? [];
      list.push(usage);
      byVideoAsset.set(usage.asset, list);
    }

    if (!usage.muted && usage.sequenceFromFrames !== null && usage.sequenceDurationFrames !== null) {
      const tlStart = usage.sequenceFromFrames / fps;
      const tlEnd = (usage.sequenceFromFrames + usage.sequenceDurationFrames) / fps;
      const srcStart = usage.startFromFrames / fps;
      const srcEnd = srcStart + (tlEnd - tlStart) * usage.playbackRate;
      unmutedWindows.push({ usage, tlStart, tlEnd, srcStart, srcEnd });
    }
  }

  for (const [asset, list] of byVideoAsset) {
    const distinctSeqs = new Set(list.map((u) => u.sequenceId));
    if (distinctSeqs.size > 1) {
      const where = list.map((u) => `${u.file}:${u.line}`).join(', ');
      findings.push({
        severity: 'warning',
        code: 'duplicate-clip',
        asset,
        message: `Clip public/${asset} is reused across ${distinctSeqs.size} sequences (${where}).`,
      });
    }
  }

  for (let i = 0; i < unmutedWindows.length; i += 1) {
    const a = unmutedWindows[i]!;
    for (let j = i + 1; j < unmutedWindows.length; j += 1) {
      const b = unmutedWindows[j]!;
      if (a.usage.asset !== b.usage.asset) continue;
      const tlGap = Math.max(a.tlStart, b.tlStart) - Math.min(a.tlEnd, b.tlEnd);
      const srcOverlap = Math.min(a.srcEnd, b.srcEnd) - Math.max(a.srcStart, b.srcStart);
      if (tlGap <= 2.0 && srcOverlap > 0.1) {
        findings.push({
          severity: 'error',
          code: 'audio-overlap',
          file: b.usage.file,
          line: b.usage.line,
          asset: a.usage.asset,
          message:
            `Overlapping unmuted source audio for ${a.usage.asset} (${roundSeconds(srcOverlap, 2)}s repeated) ` +
            `between ${a.usage.file}:${a.usage.line} and ${b.usage.file}:${b.usage.line}.`,
        });
      }
    }
  }

  if (options.checkCaptions !== undefined) {
    const cues = loadProjectCaptionCues(projectDir);
    if (cues.length === 0) {
      findings.push({
        severity: 'warning',
        code: 'caption-mismatch',
        file: 'src/lyrics.ts',
        message: 'No caption cues found in src/lyrics.ts; skip --check-captions or scaffold with `bayaan new --srt`.',
      });
    } else {
      const txRes = await transcribeMedia(
        path.resolve(deps.cwd, options.checkCaptions),
        { provider: options.provider, name: 'audit-render-captions' },
        { cwd: projectDir, exec: deps.exec, resolve: deps.resolve, env: deps.env, fetchFn: deps.fetchFn },
      );
      if (txRes.skipped || !txRes.json) {
        findings.push({
          severity: 'warning',
          code: 'caption-mismatch',
          message: txRes.message ?? 'STT not configured; skipped --check-captions.',
        });
      } else {
        const transcript = transcriptSchema.parse(JSON.parse(readFileSync(path.join(projectDir, txRes.json), 'utf8')));
        for (const cmp of compareCaptionsToTranscript(cues, transcript)) {
          if (cmp.status === 'mismatch') {
            findings.push({
              severity: 'warning',
              code: 'caption-mismatch',
              file: 'src/lyrics.ts',
              message:
                `Caption mismatch at ${cmp.start.toFixed(2)}–${cmp.end.toFixed(2)}s (sim ${cmp.similarity}): ` +
                `expected "${cmp.expected}", heard "${cmp.heard || '(silence)'}".`,
            });
          } else if (cmp.status === 'clipped') {
            findings.push({
              severity: 'warning',
              code: 'caption-clipped',
              file: 'src/lyrics.ts',
              message:
                `Possible clipped trailing word at ${cmp.start.toFixed(2)}–${cmp.end.toFixed(2)}s: ` +
                `expected "${cmp.expected}", heard "${cmp.heard}".`,
            });
          }
        }
      }
    }
  }

  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  return auditResultSchema.parse({
    ok: errors === 0,
    project: projectDir,
    fps,
    scannedUsages: usages.length,
    remotionVersions,
    findings,
    summary: { errors, warnings },
  });
}

export async function runAudit(
  dir: string | undefined,
  output: Output,
  overrides: Partial<AuditDeps> = {},
  options: AuditOptions = {},
): Promise<ExitCodeValue> {
  const result = await auditProject(dir ?? '.', overrides, options);
  output.result(result);
  output.info(
    `Audit (${result.scannedUsages} media ref${result.scannedUsages === 1 ? '' : 's'} @ ${result.fps} fps): ` +
      `${result.summary.errors} error(s), ${result.summary.warnings} warning(s)`,
  );
  for (const finding of result.findings) {
    output.info(`  [${finding.severity === 'error' ? 'ERR' : 'WRN'}] ${finding.message}`);
  }
  return result.ok ? ExitCode.Ok : ExitCode.UsageError;
}

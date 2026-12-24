import { stat } from 'node:fs/promises';
import path from 'node:path';
import { BayaanError, ExitCode, type ExitCodeValue } from '../errors.js';
import type { Output } from '../output.js';
import {
  parseRoutingIntent,
  planCapabilityRoute,
  snapshotFromDoctor,
  type RouteResult,
} from '../routing/capabilities.js';
import { collectDoctorReport, type DoctorDeps } from './doctor.js';

export interface RouteOptions {
  project?: string;
}

export async function routeCapabilities(
  intentArg: string | undefined,
  options: RouteOptions = {},
  overrides: Partial<DoctorDeps> = {},
): Promise<RouteResult> {
  const intent = parseRoutingIntent(intentArg);
  const baseCwd = overrides.cwd ?? process.cwd();
  const projectDir = path.resolve(baseCwd, options.project ?? '.');
  const st = await stat(projectDir).catch(() => null);
  if (!st?.isDirectory()) {
    throw new BayaanError(`Project directory not found: ${options.project ?? baseCwd}`);
  }
  const report = await collectDoctorReport({ ...overrides, cwd: projectDir });
  const snapshot = snapshotFromDoctor(report);
  return planCapabilityRoute(snapshot, intent);
}

export async function runRoute(
  intentArg: string | undefined,
  options: RouteOptions,
  output: Output,
  overrides: Partial<DoctorDeps> = {},
): Promise<ExitCodeValue> {
  const result = await routeCapabilities(intentArg, options, overrides);
  output.result(result);

  const { tier0, tier1, tier2, tier3 } = result.availableTiers;
  const tier1Engines = [
    tier1.ffmpegComposite ? 'ffmpeg' : null,
    tier1.melt ? 'melt' : null,
    tier1.kdenlive ? 'kdenlive' : null,
  ].filter(Boolean);
  output.info(
    `Capabilities: Tier 0 (${tier0.ready ? 'ready' : 'incomplete'}) | ` +
      `Tier 1 (${tier1Engines.length > 0 ? tier1Engines.join('+') : 'unavailable'}) | ` +
      `Tier 2 (${tier2.bestBackend === 'none' ? 'unavailable' : `cutout:${tier2.bestBackend}`}) | ` +
      `Tier 3 (${tier3.blender ? `blender ${tier3.blenderVersion ?? ''}`.trim() : 'unavailable'})`,
  );
  for (const rec of result.recommendations) {
    const tag = rec.fallbackUsed ? 'fallback' : 'native';
    output.info(
      `  ${rec.intent.padEnd(20)} [${rec.tier} / ${rec.engine} (${tag})] skill: ${rec.primarySkill}`,
    );
    for (const cmd of rec.commands) {
      output.info(`    $ ${cmd}`);
    }
    if (rec.upgradeHint) {
      output.info(`    hint: ${rec.upgradeHint}`);
    }
  }
  return ExitCode.Ok;
}

import { existsSync, readFileSync } from 'node:fs';
import { lstat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { findOnPath } from '../ffmpeg/resolve.js';
import type { FileStatus } from '../init/skills.js';

export const STT_PROVIDERS = ['auto', 'local', 'sarvam', 'deepgram', 'groq', 'openai', 'custom', 'off'] as const;
export type SttProviderOption = (typeof STT_PROVIDERS)[number];
export type ResolvedSttProvider = 'local' | 'sarvam' | 'deepgram' | 'groq' | 'openai' | 'custom';

export const STT_ENV_KEYS: readonly { provider: Exclude<ResolvedSttProvider, 'local' | 'custom'>; envVar: string }[] = [
  { provider: 'sarvam', envVar: 'SARVAM_API_KEY' },
  { provider: 'deepgram', envVar: 'DEEPGRAM_API_KEY' },
  { provider: 'groq', envVar: 'GROQ_API_KEY' },
  { provider: 'openai', envVar: 'OPENAI_API_KEY' },
];

export const ENV_EXAMPLE_CONTENT = `# Optional Speech-to-Text config for \`bayaan transcribe\`
# Copy to \`.env\` and fill in ONE option (or install whisper.cpp locally). Leave blank to skip.

# Provider override: auto | local | sarvam | deepgram | groq | openai | custom | off
BAYAAN_STT_PROVIDER=auto

# --- Option A: Local / offline (free, no key) ---
# Auto-detected if on PATH; override paths if needed:
# WHISPER_CPP_BIN=whisper-cli
# WHISPER_CPP_MODEL=~/.cache/bayaan/ggml-base.en.bin

# --- Option B: Cloud BYO key (pick any one) ---
# SARVAM_API_KEY=       # Indian + code-mixed, diarization, keyterms
# DEEPGRAM_API_KEY=     # Fast cloud STT, diarization, word timestamps
# GROQ_API_KEY=         # Ultra-fast Whisper large-v3-turbo
# OPENAI_API_KEY=       # Whisper / gpt-4o-transcribe

# --- Option C: Any other tool / self-hosted STT ---
# BAYAAN_STT_CUSTOM_CMD=my-stt --in {input} --out {output}
`;

export const sttReadinessSchema = z.object({
  configuredProvider: z.string(),
  whisperCli: z.object({ found: z.boolean(), path: z.string().nullable() }),
  whisperModel: z.object({ found: z.boolean(), path: z.string().nullable() }),
  keys: z.record(z.string(), z.boolean()),
  customCmdSet: z.boolean(),
});

export type SttReadiness = z.infer<typeof sttReadinessSchema>;

/** Expands a leading `~/` in user-supplied model paths. */
export function expandHome(filePath: string): string {
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

/** Parses simple `KEY=value` lines from `.env` without expanding code or echoing secrets. */
export function parseDotEnv(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const hashIdx = value.indexOf(' #');
      if (hashIdx >= 0) value = value.slice(0, hashIdx).trim();
    }
    vars[key] = value;
  }
  return vars;
}

/** Loads `.env` from `projectDir` merged under `process.env` (explicit shell env always wins). */
export function loadProjectEnv(
  projectDir: string,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const envPath = path.join(projectDir, '.env');
  const fileVars = existsSync(envPath) ? parseDotEnv(readFileSync(envPath, 'utf8')) : {};
  return { ...fileVars, ...baseEnv };
}

/** Writes `.env.example` idempotently without ever touching or overwriting `.env`. */
export async function ensureEnvExample(filePath: string): Promise<FileStatus> {
  const link = await lstat(filePath).catch(() => undefined);
  if (link?.isSymbolicLink()) throw new BayaanError(`refusing to write through symbolic link: ${filePath}`);
  if (link?.isFile()) {
    const existing = readFileSync(filePath, 'utf8');
    if (existing === ENV_EXAMPLE_CONTENT) return 'unchanged';
    // Leave user-customized .env.example untouched if it already exists.
    return 'unchanged';
  }
  await writeFile(filePath, ENV_EXAMPLE_CONTENT, 'utf8');
  return 'created';
}

function defaultWhisperModelCandidates(env: Record<string, string | undefined>): string[] {
  const explicit = env.WHISPER_CPP_MODEL?.trim();
  return [
    ...(explicit ? [expandHome(explicit)] : []),
    path.join(os.homedir(), '.cache', 'bayaan', 'ggml-base.en.bin'),
    path.join(os.homedir(), '.cache', 'bayaan', 'ggml-base.bin'),
    path.join(os.homedir(), '.cache', 'whisper', 'ggml-base.en.bin'),
  ];
}

/** Reports STT readiness with boolean `set`/`unset` states only — never returns secret values. */
export function inspectSttReadiness(
  projectDir: string,
  overrides: { env?: Record<string, string | undefined>; findBin?: (name: string) => string | undefined } = {},
): SttReadiness {
  const env = loadProjectEnv(projectDir, overrides.env);
  const findBin = overrides.findBin ?? ((name: string) => findOnPath(name, env));
  const whisperBinName = env.WHISPER_CPP_BIN?.trim() || 'whisper-cli';
  const whisperPath = findBin(whisperBinName) ?? (existsSync(expandHome(whisperBinName)) ? expandHome(whisperBinName) : null);
  const modelPath = defaultWhisperModelCandidates(env).find((candidate) => existsSync(candidate)) ?? null;

  const keys: Record<string, boolean> = {};
  for (const entry of STT_ENV_KEYS) {
    keys[entry.envVar] = Boolean(env[entry.envVar]?.trim());
  }
  return sttReadinessSchema.parse({
    configuredProvider: (env.BAYAAN_STT_PROVIDER?.trim() || 'auto').toLowerCase(),
    whisperCli: { found: Boolean(whisperPath), path: whisperPath },
    whisperModel: { found: Boolean(modelPath), path: modelPath },
    keys,
    customCmdSet: Boolean(env.BAYAAN_STT_CUSTOM_CMD?.trim()),
  });
}

/** Resolves the effective STT provider using deterministic priority: flag → env → auto fallback chain. */
export function resolveSttProvider(
  requested: SttProviderOption | undefined,
  readiness: SttReadiness,
): ResolvedSttProvider | null {
  const choice = (requested ?? (readiness.configuredProvider as SttProviderOption) ?? 'auto').toLowerCase() as SttProviderOption;
  if (!STT_PROVIDERS.includes(choice)) {
    throw new BayaanError(`Unknown STT provider "${choice}" (expected ${STT_PROVIDERS.join(', ')}).`);
  }
  if (choice === 'off') return null;
  if (choice !== 'auto') return choice;

  if (readiness.whisperCli.found && readiness.whisperModel.found) return 'local';
  for (const entry of STT_ENV_KEYS) {
    if (readiness.keys[entry.envVar]) return entry.provider;
  }
  if (readiness.customCmdSet) return 'custom';
  return null;
}

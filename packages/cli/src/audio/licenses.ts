import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AuditFinding } from '../commands/audit.js';
import { BayaanError } from '../errors.js';

const MANIFEST = '.bayaan/audio-licenses.json';
const CREDITS = '.bayaan/CREDITS.md';
const BED = 'public/audio/score_bed.wav';
const MIX = 'public/audio/mix.wav';

const text = z.string().trim().min(1);
export const licenseSchema = z.strictObject({
  title: text,
  artist: text,
  sourceUrl: z.httpUrl(),
  license: text,
  creditLine: text,
});

function isRelativeFile(file: string): boolean {
  return !/[\\:\0]/.test(file) && file.split('/').every((part) => part && part !== '.' && part !== '..');
}

const identity = z.strictObject({
  file: z.string().refine(isRelativeFile),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const generated = identity.extend({ file: z.literal(BED), source: identity, mixSha256: identity.shape.sha256.optional() });
const silentBed = identity.extend({ file: z.literal(BED), kind: z.literal('silent'), mixSha256: identity.shape.sha256.optional() });
const sfxManaged = identity.extend({ kind: z.literal('sfx') });
// An unlicensed build records only the file identities. Adding the five license fields by
// hand is equivalent to providing them to the builder; partial metadata is never sufficient.
const manifestSchema = z.strictObject({
  tracks: z.array(z.union([
    generated.extend(licenseSchema.shape),
    generated,
    silentBed,
    sfxManaged.extend(licenseSchema.shape),
    sfxManaged,
    identity.extend(licenseSchema.shape),
  ])).refine((tracks) => new Set(tracks.map((t) => t.file)).size === tracks.length),
});
type Track = z.infer<typeof manifestSchema>['tracks'][number];

/** Require plain files inside the project, including for reads of hand-edited manifests. */
export function projectFile(projectDir: string, file: string): string {
  if (!isRelativeFile(file)) throw new BayaanError(`Unsafe project-relative path: ${file}`);
  let current = projectDir;
  const parts = file.split('/');
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink > 1)) {
      throw new BayaanError(`Expected a regular project file without links: ${file}`);
    }
  }
  return current;
}

async function sha256(projectDir: string, file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(projectFile(projectDir, file))) hash.update(chunk);
  return hash.digest('hex');
}

const MANUAL_ENTRY_HINT =
  'Expected { "tracks": [{ "file", "sha256" (64 lowercase hex), "title", "artist", "sourceUrl" (http/https), "license", "creditLine" }] }.';

function formatZodIssue(issue: z.ZodIssue, prefix: string): string {
  const pathStr = issue.path.length > 0 ? `${prefix}.${issue.path.join('.')}` : prefix;
  return `${pathStr}: ${issue.message}`;
}

function describeManifestError(raw: unknown, error: z.ZodError): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'root value must be a JSON object with a "tracks" array.';
  }
  const obj = raw as Record<string, unknown>;
  const extraTop = Object.keys(obj).filter((k) => k !== 'tracks');
  if (extraTop.length > 0) {
    return `unrecognized top-level key(s): ${extraTop.join(', ')}.`;
  }
  if (!Array.isArray(obj.tracks)) {
    return '"tracks" must be an array.';
  }
  const seenFiles = new Set<string>();
  const manualSchema = identity.extend(licenseSchema.shape);
  const generatedLicensed = generated.extend(licenseSchema.shape);
  for (let i = 0; i < obj.tracks.length; i++) {
    const entry = obj.tracks[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return `tracks[${i}]: expected an object.`;
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.file === 'string') {
      if (seenFiles.has(rec.file)) return `tracks[${i}].file: duplicate file entry "${rec.file}".`;
      seenFiles.add(rec.file);
    }
    const isGenerated = rec.file === BED && 'source' in rec;
    const isSilentBed = rec.file === BED && rec.kind === 'silent';
    const isSfxManaged = rec.kind === 'sfx';
    const hasAnyLicenseKey = Object.keys(licenseSchema.shape).some((k) => k in rec);
    const schema = isGenerated
      ? (hasAnyLicenseKey ? generatedLicensed : generated)
      : isSilentBed
        ? silentBed
        : isSfxManaged
          ? (hasAnyLicenseKey ? sfxManaged.extend(licenseSchema.shape) : sfxManaged)
          : manualSchema;
    const parsed = schema.safeParse(entry);
    if (!parsed.success && parsed.error.issues[0]) {
      return `${formatZodIssue(parsed.error.issues[0], `tracks[${i}]`)}.`;
    }
  }
  const first = error.issues[0];
  return first ? `${formatZodIssue(first, 'manifest')}.` : 'invalid manifest structure.';
}

async function readTracks(projectDir: string): Promise<Track[]> {
  let raw: unknown;
  try {
    const json = await readFile(projectFile(projectDir, MANIFEST), 'utf8');
    raw = JSON.parse(json);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (error instanceof BayaanError) throw error;
    const detail = error instanceof SyntaxError ? `invalid JSON (${error.message}).` : (error as Error).message;
    throw new BayaanError(`Cannot read ${MANIFEST}: ${detail} ${MANUAL_ENTRY_HINT}`, undefined, { cause: error });
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = describeManifestError(raw, parsed.error);
    throw new BayaanError(`Cannot read ${MANIFEST}: ${detail} ${MANUAL_ENTRY_HINT}`, undefined, { cause: parsed.error });
  }
  return parsed.data.tracks;
}

async function hashesMatch(projectDir: string, track: Track, file = track.file): Promise<boolean> {
  try {
    if (file !== track.file && 'source' in track && file === track.source.file) {
      return await sha256(projectDir, file) === track.source.sha256;
    }
    if (await sha256(projectDir, track.file) !== track.sha256) return false;
    if ('kind' in track && track.kind === 'silent') {
      return file === BED || (file === MIX && track.mixSha256 === await sha256(projectDir, MIX));
    }
    if (!('source' in track)) return file === track.file;
    if (await sha256(projectDir, track.source.file) !== track.source.sha256) return false;
    return file === BED || (file === MIX && track.mixSha256 === await sha256(projectDir, MIX));
  } catch {
    return false;
  }
}

export interface SampleLicenseInput {
  src: string;
  license?: z.infer<typeof licenseSchema>;
}

export async function recordAudioLicenses(
  projectDir: string,
  input: {
    music?: { src: string; license?: z.infer<typeof licenseSchema> };
    sfxSamples?: readonly SampleLicenseInput[];
  },
  stagingDir?: string,
): Promise<string[]> {
  const previous = await readTracks(projectDir);
  const warnings: string[] = [];

  // Merge duplicate SFX sample entries by src; never silently drop a license supplied on a later cue.
  const mergedSfx = new Map<string, z.infer<typeof licenseSchema> | undefined>();
  for (const sample of input.sfxSamples ?? []) {
    const parsedLicense = sample.license ? licenseSchema.parse(sample.license) : undefined;
    if (!mergedSfx.has(sample.src)) {
      mergedSfx.set(sample.src, parsedLicense);
    } else if (parsedLicense) {
      const existing = mergedSfx.get(sample.src);
      if (existing && JSON.stringify(existing) !== JSON.stringify(parsedLicense)) {
        throw new BayaanError(`Conflicting license metadata for SFX sample "${sample.src}".`);
      }
      mergedSfx.set(sample.src, parsedLicense);
    }
  }

  // Prune previous auto-managed BED and SFX entries while preserving manual music entries.
  const tracks = previous.filter((t) =>
    t.file !== BED &&
    !('kind' in t && t.kind === 'sfx') &&
    !mergedSfx.has(t.file),
  );
  const outputHash = (file: string) => stagingDir
    ? sha256(stagingDir, path.basename(file)) : sha256(projectDir, file);
  const bedSha256 = await outputHash(BED);
  const mixSha256 = await outputHash(MIX).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });

  if (input.music) {
    const { src, license } = input.music;
    const source = { file: src, sha256: await sha256(projectDir, src) };
    const oldBed = previous.find((t) => t.file === BED);
    // Do not erase a hand-entered license on an identical rebuild, or carry it to new bytes.
    if (!license && oldBed && 'license' in oldBed && 'source' in oldBed &&
      oldBed.source.file === src && oldBed.source.sha256 === source.sha256 && oldBed.sha256 === bedSha256) {
      tracks.push({ ...oldBed, mixSha256 });
      warnings.push(`No music license supplied; retained the matching entry in ${MANIFEST}.`);
    } else {
      tracks.push({
        file: BED, sha256: bedSha256, source, mixSha256,
        ...(license && licenseSchema.parse(license)),
      });
      if (!license) warnings.push(`No music license supplied for ${src}; add attribution and license details to ${MANIFEST}.`);
    }
  } else {
    tracks.push({ file: BED, kind: 'silent', sha256: bedSha256, mixSha256 });
  }

  for (const [src, license] of mergedSfx) {
    const fileHash = await sha256(projectDir, src);
    const oldEntry = previous.find((t) => t.file === src && !('source' in t));
    if (license) {
      tracks.push({ file: src, kind: 'sfx', sha256: fileHash, ...license });
    } else if (oldEntry && 'license' in oldEntry && oldEntry.sha256 === fileHash) {
      tracks.push({
        file: src,
        kind: 'sfx',
        sha256: fileHash,
        title: oldEntry.title,
        artist: oldEntry.artist,
        sourceUrl: oldEntry.sourceUrl,
        license: oldEntry.license,
        creditLine: oldEntry.creditLine,
      });
      warnings.push(`No SFX license supplied for ${src}; retained the matching entry in ${MANIFEST}.`);
    } else {
      tracks.push({ file: src, kind: 'sfx', sha256: fileHash });
      warnings.push(`No license supplied for SFX sample ${src}; add attribution to ${MANIFEST} if required.`);
    }
  }

  const credits = new Set<string>();
  for (const track of tracks) {
    if (!('license' in track)) continue;
    if (track.file === BED || await hashesMatch(projectDir, track)) {
      credits.add(`${track.creditLine}\n${track.sourceUrl}`);
    } else {
      warnings.push(`Omitting stale credit for ${track.file}; check ${MANIFEST}.`);
    }
  }
  const manifest = stagingDir ? projectFile(stagingDir, path.basename(MANIFEST)) : projectFile(projectDir, MANIFEST);
  const creditsFile = stagingDir ? projectFile(stagingDir, path.basename(CREDITS)) : projectFile(projectDir, CREDITS);
  await mkdir(path.dirname(manifest), { recursive: true });
  await writeFile(manifest, `${JSON.stringify({ tracks }, null, 2)}\n`);
  await writeFile(creditsFile, ['# Music credits', ...credits].join('\n\n') + '\n');
  return warnings;
}

export async function recordMusicLicense(
  projectDir: string,
  src: string,
  license: z.infer<typeof licenseSchema> | undefined,
  stagingDir?: string,
): Promise<string[]> {
  return recordAudioLicenses(projectDir, { music: { src, license } }, stagingDir);
}

const NON_MUSIC = /(?:^|\/)(?:vo|voice[-_ ]?over|voice|dialogue|narration|speech|sfx|fx|sound[-_ ]?effects?|sub_hit|riser|whoosh|ui_pop|tick)(?=[/._\d -])/i;

export async function auditAudioLicenses(
  projectDir: string,
  imports: { file: string; line: number; asset: string }[],
): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = [];
  const seen = new Set<string>();
  let tracks: Track[] | undefined;
  let invalidManifest = false;
  for (const usage of imports) {
    const { asset } = usage;
    if (seen.has(asset)) continue;
    seen.add(asset);
    if (/^audio\/reference\.[^/]+$/i.test(asset)) {
      findings.push({
        ...usage, severity: 'warning', code: 'reference-audio',
        message: `public/${asset} is a reference timing guide; replace it with licensed music before publishing.`,
      });
      continue;
    }
    if (NON_MUSIC.test(asset) || invalidManifest) continue;
    if (!tracks) {
      try {
        tracks = await readTracks(projectDir);
      } catch (error) {
        findings.push({ severity: 'warning', code: 'audio-license-missing', message: (error as Error).message, file: MANIFEST });
        invalidManifest = true;
        continue;
      }
    }
    const file = `public/${asset}`;
    // A generated mix carries the bed's license (or silent-bed marker on SFX-only builds), plus any managed SFX samples.
    const track = tracks.find((t) => t.file === file) ??
      tracks.find((t) => ('source' in t || ('kind' in t && t.kind === 'silent')) && (file === MIX || ('source' in t && file === t.source.file)));
    const isSilentBedTrack = track !== undefined && 'kind' in track && track.kind === 'silent';
    if (!track || (!isSilentBedTrack && !('license' in track))) {
      findings.push({
        ...usage, severity: 'warning', code: 'audio-license-missing',
        message: `Missing music license for ${file}; add a verified entry to ${MANIFEST}.`,
      });
    } else if (!await hashesMatch(projectDir, track, file)) {
      findings.push({
        ...usage, severity: 'warning', code: 'audio-license-stale',
        message: `Music file or source for ${file} is missing or changed; verify its license and update ${MANIFEST}.`,
      });
    }
    if (file === MIX) {
      for (const sfxTrack of tracks) {
        if (!('kind' in sfxTrack && sfxTrack.kind === 'sfx')) continue;
        if (!('license' in sfxTrack)) {
          findings.push({
            ...usage, severity: 'warning', code: 'audio-license-missing',
            message: `Missing SFX sample license for ${sfxTrack.file} baked into ${file}; add a verified entry to ${MANIFEST}.`,
          });
        } else if (!await hashesMatch(projectDir, sfxTrack)) {
          findings.push({
            ...usage, severity: 'warning', code: 'audio-license-stale',
            message: `SFX sample ${sfxTrack.file} baked into ${file} is missing or changed; verify its license and update ${MANIFEST}.`,
          });
        }
      }
    }
  }
  return findings;
}

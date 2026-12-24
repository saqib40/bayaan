import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { licenseSchema, recordMusicLicense } from '../src/audio/licenses.js';
import { auditProject } from '../src/commands/audit.js';

const license = {
  title: 'Track', artist: 'Artist', sourceUrl: 'https://example.org/track',
  license: 'Attribution required', creditLine: 'Music: "Track" by Artist',
};
const manifest = '.bayaan/audio-licenses.json';
const credits = '.bayaan/CREDITS.md';
const original = 'work/song.wav';
const bed = 'public/audio/score_bed.wav';
const mix = 'public/audio/mix.wav';
const sha = (data: string) => createHash('sha256').update(data).digest('hex');

let project: string;
const read = (file: string) => readFileSync(path.join(project, file), 'utf8');
function put(file: string, data: string) {
  mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  writeFileSync(path.join(project, file), data);
}
function audit(tsx: string) {
  put('src/Main.tsx', tsx);
  return auditProject(project, { resolve: { env: {}, findOnPath: () => undefined, bundledPath: () => undefined } });
}
const bedTag = '<Audio src={staticFile("audio/score_bed.wav")} />';
const mixTag = '<Audio src={staticFile("audio/mix.wav")} />';

beforeEach(() => {
  const root = path.resolve('.test-tmp');
  mkdirSync(root, { recursive: true });
  project = mkdtempSync(path.join(root, 'license-'));
  put(original, 'music');
  put(bed, 'bed');
  put(mix, 'mix');
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe('music attribution and audit', () => {
  it('records the source, bed and mix identities and renders copyable credits deterministically', async () => {
    expect(await recordMusicLicense(project, original, license)).toEqual([]);
    const json = read(manifest);
    expect(JSON.parse(json)).toEqual({ tracks: [{
      ...license, file: bed, sha256: sha('bed'), source: { file: original, sha256: sha('music') }, mixSha256: sha('mix'),
    }] });
    expect(read(credits)).toBe(`# Music credits\n\n${license.creditLine}\n${license.sourceUrl}\n`);
    await recordMusicLicense(project, original, license);
    expect(read(manifest)).toBe(json);
    expect((await audit(bedTag + mixTag)).findings).toEqual([]);
  });

  it.each([original, bed, mix])('warns on changed %s without failing the audit', async (file) => {
    await recordMusicLicense(project, original, license);
    put(file, 'replacement');
    const result = await audit(file === mix ? mixTag : bedTag);
    expect(result.ok).toBe(true);
    expect(result.findings).toMatchObject([{ severity: 'warning', code: 'audio-license-stale' }]);
  });

  it('does not reuse previous authorization on a rebuild without a license; supports manual completion', async () => {
    await recordMusicLicense(project, original, license);
    put(original, 'new song');
    const warnings = await recordMusicLicense(project, original, undefined);
    expect(warnings).toHaveLength(1);
    expect(read(credits)).not.toContain(license.creditLine);
    const { tracks } = JSON.parse(read(manifest));
    expect(tracks[0]).not.toHaveProperty('license');
    expect((await audit(bedTag)).findings).toMatchObject([{ code: 'audio-license-missing' }]);
    put(manifest, JSON.stringify({ tracks: [{ ...tracks[0], ...license }] }));
    expect((await audit(bedTag)).findings).toEqual([]);
    await recordMusicLicense(project, original, undefined);
    expect(read(credits)).toContain(license.creditLine);
    put(bed, 'different bed');
    await recordMusicLicense(project, original, undefined);
    expect(read(credits)).not.toContain(license.creditLine);
  });

  it('retains direct manual entries and checks the active track only once', async () => {
    const file = 'public/audio/theme.mp3';
    put(file, 'theme');
    const tag = '<Audio src={staticFile("audio/theme.mp3")} />';
    expect((await audit(tag + tag)).findings).toMatchObject([{ code: 'audio-license-missing', asset: 'audio/theme.mp3' }]);
    const manual = { ...license, creditLine: 'Theme attribution', file, sha256: sha('theme') };
    put(manifest, JSON.stringify({ tracks: [manual] }));
    await recordMusicLicense(project, original, license);
    expect(JSON.parse(read(manifest)).tracks).toContainEqual(manual);
    expect(read(credits)).toContain(manual.creditLine);
    expect((await audit(tag)).findings).toEqual([]);
    put(file, 'changed');
    expect((await audit(tag)).findings).toMatchObject([{ code: 'audio-license-stale' }]);
    expect(await recordMusicLicense(project, original, license)).toHaveLength(1);
    expect(read(credits)).not.toContain(manual.creditLine);
  });

  it('resolves scaffold references only when configured and imported, including example music', async () => {
    const jsx = '{reference.audio ? <Audio src={staticFile(reference.audio)} /> : null}';
    put('public/audio/reference.m4a', 'reference');
    put('src/timeline.ts', 'export const reference = { /*\n audio: "audio/reference.m4a",\n */ audio: null as string | null };');
    expect((await audit(jsx)).findings).toEqual([]);
    put('src/timeline.ts', [
      'export const reference = {',
      '  name: "demo",',
      '  audio: "audio/reference.m4a" as string | null,',
      '};',
      'export const music: string | null = "audio/theme.wav";',
    ].join('\n'));
    expect((await audit('// ' + jsx)).findings).toEqual([]);
    const result = await audit(jsx + '\n<Audio src={staticFile(music)} />');
    expect(result.ok).toBe(true);
    expect(result.findings).toMatchObject([
      { code: 'reference-audio', asset: 'audio/reference.m4a', line: 1 },
      { code: 'audio-license-missing', asset: 'audio/theme.wav', line: 2 },
    ]);
  });

  it('warns about literal and imported reference audio, not VO, effects or unused files', async () => {
    const exempt = ['audio/vo.wav', 'audio/vo_01.wav', 'voiceover/intro.wav', 'audio/sfx_stem.wav', 'sfx/tick.wav', 'audio/whoosh.wav'];
    for (const asset of exempt) put(`public/${asset}`, 'voice or effect');
    const result = await audit([
      ...exempt.map((asset) => `<Audio src={staticFile('${asset}')} />`),
      '// <Audio src={staticFile("audio/reference.flac")} />',
      'const message = `example: staticFile("audio/example.wav")`;',
      'const reference = staticFile("audio/reference.wav");',
      'import guide from "../public/audio/reference.mp3";',
    ].join('\n'));
    expect(result.findings).toMatchObject([
      { code: 'reference-audio', asset: 'audio/reference.wav' },
      { code: 'reference-audio', asset: 'audio/reference.mp3' },
    ]);
  });

  it('does not overwrite malformed manifests or fail an audit for invalid license metadata', async () => {
    expect(licenseSchema.safeParse({ ...license, artist: '  ' }).success).toBe(false);
    expect(licenseSchema.safeParse({ ...license, sourceUrl: 'file:///private' }).success).toBe(false);
    put(manifest, '{bad');
    await expect(recordMusicLicense(project, original, license)).rejects.toThrow(/audio-licenses.*invalid JSON/i);
    expect(read(manifest)).toBe('{bad');
    const result = await audit(bedTag);
    expect(result.ok).toBe(true);
    expect(result.findings[0]?.message).toContain(manifest);
    expect(result.findings[0]?.message).toContain('"creditLine"');
  });

  it('reports specific field mismatches and expected schema hints for manual manifests (#32)', async () => {
    const file = 'public/audio/theme.mp3';
    put(file, 'theme');
    const tag = '<Audio src={staticFile("audio/theme.mp3")} />';

    // Missing creditLine
    put(manifest, JSON.stringify({
      tracks: [{ file, sha256: sha('theme'), title: 'T', artist: 'A', sourceUrl: 'https://example.org', license: 'CC-BY' }],
    }));
    const missingField = await audit(tag);
    expect(missingField.findings[0]?.message).toContain('tracks[0].creditLine');
    expect(missingField.findings[0]?.message).toContain('Expected { "tracks"');

    // Invalid sha256 (uppercase / wrong length)
    put(manifest, JSON.stringify({
      tracks: [{ ...license, file, sha256: 'NOT_A_HASH' }],
    }));
    const badHash = await audit(tag);
    expect(badHash.findings[0]?.message).toContain('tracks[0].sha256');

    // Unrecognized key
    put(manifest, JSON.stringify({
      tracks: [{ ...license, file, sha256: sha('theme'), extraKey: true }],
    }));
    const extraKey = await audit(tag);
    expect(extraKey.findings[0]?.message).toContain('extraKey');

    // Duplicate file entries
    put(manifest, JSON.stringify({
      tracks: [
        { ...license, file, sha256: sha('theme') },
        { ...license, file, sha256: sha('theme') },
      ],
    }));
    const dup = await audit(tag);
    expect(dup.findings[0]?.message).toContain('duplicate file entry');
  });

  it('rejects traversal and symlinks on inputs and outputs', async () => {
    for (const unsafe of ['../song.wav', '/file.wav', 'C:\\file.wav', 'work/../song.wav']) {
      await expect(recordMusicLicense(project, unsafe, license)).rejects.toThrow(/Unsafe/);
    }
    symlinkSync(path.join(project, original), path.join(project, 'alias.wav'));
    await expect(recordMusicLicense(project, 'alias.wav', license)).rejects.toThrow(/links/);
    mkdirSync(path.join(project, '.bayaan'));
    symlinkSync(path.join(project, original), path.join(project, credits));
    await expect(recordMusicLicense(project, original, license)).rejects.toThrow(/links/);
    expect(read(original)).toBe('music');
  });
});

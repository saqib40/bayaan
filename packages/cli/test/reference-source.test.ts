import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveRecordedSource, resolveReferenceSource } from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let root: string;

beforeEach(() => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  root = mkdtempSync(path.join(tmpRoot, 'reference-source-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('resolveRecordedSource', () => {
  it('keeps absolute paths and resolves relative paths with either slash style', () => {
    expect(resolveRecordedSource('/videos/ref.mp4', root)).toBe(path.resolve('/videos/ref.mp4'));
    expect(resolveRecordedSource('clips/ref.mp4', root)).toBe(path.join(root, 'clips', 'ref.mp4'));
    expect(resolveRecordedSource('..\\..\\clips\\ref.mp4', root)).toBe(path.resolve(root, '..', '..', 'clips', 'ref.mp4'));
  });
});

describe('resolveReferenceSource', () => {
  it('prefers the ignored .source sidecar over meta.json', async () => {
    const reference = path.join(root, 'reference');
    const sidecarVideo = path.join(root, 'sidecar.mp4');
    const recordedVideo = path.join(root, 'recorded.mp4');
    mkdirSync(reference, { recursive: true });
    writeFileSync(sidecarVideo, '');
    writeFileSync(recordedVideo, '');
    writeFileSync(path.join(reference, '.source'), `${sidecarVideo}\n`);

    await expect(resolveReferenceSource(reference, path.basename(recordedVideo))).resolves.toBe(sidecarVideo);
  });

  it('falls back to meta.json relative to the reference directory, then the fallback roots', async () => {
    const reference = path.join(root, 'project', '.bayaan', 'reference', 'demo');
    const sibling = path.join(reference, 'demo.mp4');
    const fallback = path.join(root, 'elsewhere', 'demo.mp4');
    mkdirSync(reference, { recursive: true });
    mkdirSync(path.dirname(fallback), { recursive: true });
    writeFileSync(sibling, '');

    await expect(resolveReferenceSource(reference, 'demo.mp4')).resolves.toBe(sibling);
    rmSync(sibling);
    writeFileSync(fallback, '');
    await expect(resolveReferenceSource(reference, 'demo.mp4', [path.join(root, 'elsewhere')])).resolves.toBe(fallback);
  });

  it('returns null when no candidate is a regular file', async () => {
    const reference = path.join(root, 'reference');
    mkdirSync(reference, { recursive: true });

    await expect(resolveReferenceSource(reference, 'missing.mp4')).resolves.toBeNull();
  });
});

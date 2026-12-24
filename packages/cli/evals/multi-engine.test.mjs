import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ffmpeg } from './media.mjs';
import {
  gradeBt709Video,
  gradeMltExport,
  gradeOtioExport,
  gradeRouteReport,
  gradeVfxPresets,
} from './multi-engine.mjs';

test('gradeBt709Video verifies BT.709 color tags, dimensions, and duration bounds', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bayaan-eval-bt709-'));
  try {
    const good = path.join(dir, 'good.mp4');
    const untagged = path.join(dir, 'untagged.mp4');
    ffmpeg([
      '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=1:r=15',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-movflags', '+write_colr', '-y', good,
    ]);
    ffmpeg([
      '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=1:r=15',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', untagged,
    ]);

    assert.equal(
      gradeBt709Video(good, { minDuration: 0.8, maxDuration: 1.2, expectedWidth: 160, expectedHeight: 90 }).passed,
      true,
    );
    assert.equal(
      gradeBt709Video(good, { minDuration: 0.1, maxDuration: 0.5, expectedWidth: 160, expectedHeight: 90 }).passed,
      false,
    );
    assert.equal(
      gradeBt709Video(untagged, { minDuration: 0.8, maxDuration: 1.2, expectedWidth: 160, expectedHeight: 90 }).passed,
      false,
    );
    assert.equal(gradeBt709Video(path.join(dir, 'missing.mp4')).passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gradeOtioExport accepts valid Timeline.1 JSON with clips and rejects empty or malformed payloads', () => {
  const valid = JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    tracks: { children: [{ OTIO_SCHEMA: 'Track.1', children: [{ OTIO_SCHEMA: 'Clip.2' }] }] },
  });
  assert.equal(gradeOtioExport(valid).passed, true);
  const emptyTrack = JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    tracks: { children: [{ OTIO_SCHEMA: 'Track.1', children: [] }] },
  });
  assert.equal(gradeOtioExport(emptyTrack).passed, false);
  assert.equal(gradeOtioExport('{"OTIO_SCHEMA":"Other"}').passed, false);
  assert.equal(gradeOtioExport('not json').passed, false);
});

test('gradeMltExport verifies root element, single-tag profile dimensions, tractor/playlist, and clips', () => {
  const valid = '<mlt><profile width="320" height="180"/><producer id="p0"/><playlist id="pl"><entry producer="p0"/></playlist><tractor/></mlt>';
  assert.equal(gradeMltExport(valid).passed, true);
  // Empty playlist (no producer/entry) must fail
  const noClips = '<mlt><profile width="320" height="180"/><playlist/><tractor/></mlt>';
  assert.equal(gradeMltExport(noClips).passed, false);
  // Height outside <profile> tag must fail
  const splitProfile = '<mlt><profile width="320"/><meta height="180"/><producer id="p0"/><playlist><entry producer="p0"/></playlist><tractor/></mlt>';
  assert.equal(gradeMltExport(splitProfile).passed, false);
  assert.equal(gradeMltExport('<mlt></mlt>').passed, false);
});

test('gradeVfxPresets verifies all 3 built-in Blender presets and blender status object', () => {
  assert.equal(
    gradeVfxPresets({
      ok: true,
      blender: { found: false },
      presets: [{ id: 'title-3d' }, { id: 'device-stage' }, { id: 'filmic-grade' }],
    }).passed,
    true,
  );
  assert.equal(
    gradeVfxPresets({ ok: true, blender: { found: false }, presets: [{ id: 'title-3d' }] }).passed,
    false,
  );
});

test('gradeRouteReport verifies all 6 routing intents and capability tiers', () => {
  const recs = [
    'motion-graphics',
    'footage-edit',
    'text-behind-subject',
    'hero-3d',
    'filmic-finish',
    'nle-handoff',
  ].map(intent => ({
    intent,
    tier: 'tier0',
    engine: 'ffmpeg',
    primarySkill: 'bayaan-workflow',
    commands: ['bayaan doctor --json'],
  }));
  assert.equal(
    gradeRouteReport({
      ok: true,
      intent: 'all',
      availableTiers: { tier0: { ready: true }, tier3: { blender: false } },
      recommendations: recs,
    }).passed,
    true,
  );
  assert.equal(
    gradeRouteReport({
      ok: true,
      intent: 'all',
      availableTiers: { tier0: { ready: true }, tier3: { blender: false } },
      recommendations: recs.slice(0, 3),
    }).passed,
    false,
  );
});

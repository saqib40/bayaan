import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ffmpeg } from './media.mjs';
import { gradeAudio, gradeRoll, gradeTimeline } from './ripple.mjs';

test('ripple requires the complete edit and unchanged reference timing', () => {
  const before = `
    export const FPS = 30;
    export const DURATION_IN_FRAMES = 300;
    export const reference = {name: 'ref', duration: 10, audio: null as string | null};
    export const beats: readonly number[] = [];
    export const scenes = [
      {id: 'scene01', from: 0, durationInFrames: 90, refRange: [0, 3]},
      {id: 'scene02', from: 90, durationInFrames: 90, refRange: [3, 6]},
      {id: 'scene03', from: 180, durationInFrames: 120, refRange: [6, 10]},
    ] as const satisfies readonly SceneTiming[];`;
  const after = before.replace('300', '315').replace('durationInFrames: 90', 'durationInFrames: 105')
    .replace('from: 90', 'from: 105').replace('from: 180', 'from: 195');
  assert.equal(gradeTimeline(before, after).passed, true);
  for (const wrong of [
    before, after.replace('315', '300'), after.replace('195', '180'), after.replace('scene03', 'scene02'),
    after.replace('[3, 6]', '[3.5, 6.5]'), after.replace('duration: 10', 'duration: 10.5'),
    after.replace('export const FPS', '// export const FPS'), after + '\nexport const FPS = 30;',
  ]) assert.equal(gradeTimeline(before, wrong).passed, false, wrong);
});

test('roll grading rejects a moved beat, stale act, changed reference or rippled later cut', () => {
  const fixed = `
    export const FPS = 30;
    export const DURATION_IN_FRAMES = 300;
    export const beats = [0,90,102,180];
    export const scenes = [
      {id:'scene01',from:0,durationInFrames:90,refRange:[0,3]},
      {id:'scene02',from:90,durationInFrames:90,refRange:[3,6]},
      {id:'scene03',from:180,durationInFrames:120,refRange:[6,10]}
    ];
    export const acts = [{id:'intro',from:0,durationInFrames:90}];`;
  assert.equal(gradeRoll(fixed).passed, true);
  for (const wrong of [
    fixed.replace('102', '103'), fixed.replace('90}]', '102}]'), fixed.replace('[0,3]', '[0,3.4]'),
    fixed.replace('from:180', 'from:168'), fixed.replace('300', '288'), fixed.replace('from:90', 'from:102'),
  ]) assert.equal(gradeRoll(wrong).passed, false, wrong);
});

test('decoded edit controls catch stale cues, single-sample shifts and a stale or short mix', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bayaan-ripple-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, pcm, right = pcm) => {
    const mono = name === 'sfx_stem';
    const data = mono ? pcm : Float32Array.from({ length: 2 * pcm.length },
      (_, i) => (i % 2 ? right : pcm)[Math.floor(i / 2)]);
    ffmpeg([
      '-y', '-f', 'f32le', '-ar', '48000', '-ac', mono ? '1' : '2', '-i', 'pipe:0',
      '-c:a', 'pcm_s24le', path.join(dir, `${name}.wav`),
    ], Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  };

  function render(bedStart, sfxStart, samples = 504_000) {
    const bed = new Float32Array(samples);
    const sfx = new Float32Array(samples);
    for (let i = 0; i < 144_000; i++) bed[bedStart + i] = 0.2 * Math.sin(2 * Math.PI * 880 * i / 48_000);
    for (let i = 0; i < 4_800; i++) sfx[sfxStart + i] = 0.3 * Math.cos(2 * Math.PI * 400 * i / 48_000);
    write('score_bed', bed);
    write('sfx_stem', sfx);
    const mix = bed.map((v, i) => v + sfx[i]);
    write('mix', mix);
    return mix;
  }

  assert.equal(gradeAudio(dir).passed, false);
  const stale = render(144_000, 288_000);
  assert.equal(gradeAudio(dir).passed, false);
  render(167_999, 312_000);
  assert.equal(gradeAudio(dir).passed, false);
  render(168_000, 312_001);
  assert.equal(gradeAudio(dir).passed, false);
  const correct = render(168_000, 312_000);
  assert.equal(gradeAudio(dir).passed, true);
  write('mix', correct, stale);
  assert.equal(gradeAudio(dir).passed, false);
  write('mix', stale);
  assert.equal(gradeAudio(dir).passed, false);
  write('mix', correct.subarray(0, -1));
  assert.equal(gradeAudio(dir).passed, false);
  render(144_000, 288_000, 480_000);
  assert.equal(gradeAudio(dir, true).passed, true);
  render(144_001, 288_000, 480_000);
  assert.equal(gradeAudio(dir, true).passed, false);
  render(144_000, 288_001, 480_000);
  assert.equal(gradeAudio(dir, true).passed, false);
});

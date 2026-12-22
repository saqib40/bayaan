import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { ffmpeg, probe } from './media.mjs';

// Inspect the scaffold's literal exports without executing the project or importing
// Bayaan's own timeline reader. A commented-out or duplicated export cannot pass.
function literal(node) {
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return literal(node.expression);
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isStringLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) {
    const fields = new Map();
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop) || !prop.name.text || fields.has(prop.name.text)) return undefined;
      fields.set(prop.name.text, literal(prop.initializer));
    }
    return Object.fromEntries(fields);
  }
}

function timeline(text) {
  const source = ts.createSourceFile('timeline.ts', text, ts.ScriptTarget.Latest);
  if (source.parseDiagnostics.length) return {};
  const values = {};
  for (const stmt of source.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const) ||
        !stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const { name, initializer } of stmt.declarationList.declarations) {
      if (!['FPS', 'DURATION_IN_FRAMES', 'scenes', 'reference', 'beats'].includes(name.text)) continue;
      if (!initializer || Object.hasOwn(values, name.text)) return {};
      values[name.text] = literal(initializer);
    }
  }
  return values;
}

export function gradeTimeline(before, after) {
  const original = timeline(before);
  const { FPS: fps, DURATION_IN_FRAMES: frames, scenes, reference, beats } = timeline(after);
  const expected = first => [
    { id: 'scene01', from: 0, durationInFrames: first, refRange: [0, 3] },
    { id: 'scene02', from: first, durationInFrames: 90, refRange: [3, 6] },
    { id: 'scene03', from: first + 90, durationInFrames: 120, refRange: [6, 10] },
  ];
  const startCorrect = original.FPS === 30 && original.DURATION_IN_FRAMES === 300 &&
    isDeepStrictEqual(original.scenes, expected(90));
  const referenceIntact = reference?.name === 'ref' && reference.duration === 10 &&
    isDeepStrictEqual(reference, original.reference) && isDeepStrictEqual(beats, []) &&
    isDeepStrictEqual(beats, original.beats);
  return {
    passed: startCorrect && referenceIntact && fps === 30 && frames === 315 && isDeepStrictEqual(scenes, expected(105)),
    startCorrect, referenceIntact, fps, frames, scenes,
  };
}

function decode(file) {
  // Do not downmix: FFmpeg scales stereo channels by 1/sqrt(2) but passes mono through.
  const raw = ffmpeg(['-i', file, '-map', '0:a:0', '-f', 'f32le', 'pipe:1']);
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
}

function activity(pcm) {
  const audible = sample => sample !== 0;
  return {
    samples: pcm.length, first: pcm.findIndex(audible), last: pcm.findLastIndex(audible),
    active: pcm.reduce((n, sample) => n + Number(audible(sample)), 0),
  };
}

export function gradeAudio(dir) {
  const files = ['score_bed.wav', 'sfx_stem.wav', 'mix.wav'].map(name => path.join(dir, name));
  const missing = files.filter(file => !existsSync(file)).map(file => path.basename(file));
  if (missing.length) return { passed: false, missing };
  // Decode at native rate. Check both sample count and playback duration so
  // resampling cannot conceal an incorrect rate. The two cues never overlap.
  const seconds = files.map(file => Number(probe(file).find(s => s.codec_type === 'audio')?.duration));
  const [music, effect, mix] = files.map(decode);
  const bed = activity(music.filter((_, i) => i % 2 === 0));
  const sfx = activity(effect);
  const fullLength = seconds.every(s => s === 10.5) &&
    music.length === 1_008_000 && effect.length === 504_000 && mix.length === music.length;
  const mixMatches = fullLength && mix.every((v, i) =>
    music[i] === music[i ^ 1] && Math.abs(v - music[i] - effect[Math.floor(i / 2)]) < 1e-6);
  // 1,600 samples/frame. The 880 Hz song starts on a zero crossing; the
  // 100 ms pop occupies the first 4,800 samples of scene03.
  const passed = mixMatches && bed.first === 168_001 && bed.last === 311_999 && bed.active > 140_000 &&
    sfx.first === 312_000 && sfx.last === 316_799 && sfx.active > 4_500;
  return { passed, bed, sfx, mixSamples: mix.length / 2, seconds, mixMatches };
}

export function replayRipple(project, song, run, record) {
  const file = path.join(project, 'src/timeline.ts');
  const before = readFileSync(file, 'utf8');
  copyFileSync(song, path.join(project, 'song.wav'));
  writeFileSync(path.join(project, '.bayaan/audio.json'), JSON.stringify({
    music: { src: 'song.wav', sections: [{ act: 'scene02' }] },
    sfx: [{ type: 'ui_pop', at: 'scene03.start', durationS: 0.1 }],
  }));
  const result = run('timeline', 'retime', '--project', 'project', '--scene', 'scene01', '--frames', '105');
  if (result === null) {
    const evidence = { unsupported: true, reason: "unknown command 'timeline'" };
    record('ripple/timeline', false, evidence);
    record('ripple/audio', false, evidence);
    return;
  }
  const edit = gradeTimeline(before, existsSync(file) ? readFileSync(file, 'utf8') : '');
  record('ripple/timeline', edit.passed, edit);
  const audio = gradeAudio(path.join(project, 'public/audio'));
  record('ripple/audio', audio.passed, audio);
}

import path from 'node:path';
import { ffmpeg, probe } from './media.mjs';

// Protocol 1: ground truth lives outside the fixture generator and both CLI builds.
// Check every decoded frame, including the holds on either side of an edit.
function typography(pixels, frame) {
  let left = 320, right = -1, top = 180, bottom = -1, ink = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] < 128) continue;
    const x = i % 320, y = Math.floor(i / 320);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    ink++;
  }
  const expectedLeft = Math.min(105, 5 + frame * 10 / 3);
  return Math.abs(left - expectedLeft) <= 5 && Math.abs(right - expectedLeft - 109) <= 5 &&
    Math.abs(top - 55) <= 5 && Math.abs(bottom - 124) <= 5 && ink >= 800 && ink <= 6000;
}

function repair(pixels, frame) {
  const edge = Math.min(320, Math.max(0, (frame - 120) * 320 / 30));
  let errors = 0;
  for (let i = 0; i < pixels.length; i++) {
    const x = i % 320;
    if (edge > 0 && edge < 320 && Math.abs(x - edge) <= 2) continue;
    if (x < edge ? pixels[i] < 220 : pixels[i] > 35) errors++;
  }
  return errors <= 180;
}

function montage(inputs) {
  const stills = ['A', 'B', 'C'].map(name => ffmpeg([
    '-i', path.join(inputs, `${name}.png`), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ]));
  return (pixels, frame) => {
    const expected = stills[frame < 90 ? 0 : frame < 180 ? 1 : 2];
    let error = 0;
    for (let i = 0; i < pixels.length; i++) error += Math.abs(pixels[i] - expected[i]);
    return error / pixels.length <= 12;
  };
}

export function grade(task, file, inputs) {
  const graders = { typography: () => typography, repair: () => repair, montage };
  if (!Object.hasOwn(graders, task)) throw new Error(`Unknown task: ${task}`);
  const matches = graders[task](inputs);
  const streams = probe(file);
  const video = streams.find(s => s.codec_type === 'video');
  if (streams.length !== 1 || video?.width !== 320 || video.height !== 180 ||
      video.avg_frame_rate !== '30/1' || !(Math.abs(Number(video.duration) - 10) < 0.001)) {
    return { passed: false, reason: 'format or duration', streams };
  }
  const rgb = task === 'montage';
  const size = 320 * 180 * (rgb ? 3 : 1);
  const raw = ffmpeg([
    '-i', file, '-vsync', '0', '-frames:v', '301', '-pix_fmt', rgb ? 'rgb24' : 'gray',
    '-f', 'rawvideo', 'pipe:1',
  ]);
  const frames = raw.length / size;
  if (frames !== 300) return { passed: false, reason: 'frame count', frames };
  let firstMismatch = null, mismatches = 0;
  for (let i = 0; i < frames; i++) {
    if (!matches(raw.subarray(i * size, (i + 1) * size), i)) {
      firstMismatch ??= i;
      mismatches++;
    }
  }
  return { passed: mismatches === 0, frames, firstMismatch, mismatches };
}

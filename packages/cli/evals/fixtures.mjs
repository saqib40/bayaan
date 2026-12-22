import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ffmpeg } from './media.mjs';

// Draw the cards ourselves: no system font, drawtext, browser or random seed required.
const glyphs = {
  G: [14, 17, 16, 23, 17, 17, 14],
  O: [14, 17, 17, 17, 17, 17, 14],
  U: [17, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
};

function card(word, x) {
  const pixels = Buffer.alloc(320 * 180);
  for (let i = 0; i < word.length; i++) {
    glyphs[word[i]].forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (!(bits & (16 >> col))) continue;
        for (let y = 55 + row * 10; y < 65 + row * 10; y++) {
          const start = y * 320 + x + i * 60 + col * 10;
          pixels.fill(255, start, start + 10);
        }
      }
    });
  }
  return pixels;
}

function wipe(frame) {
  const pixels = Buffer.alloc(320 * 180);
  const edge = Math.round(320 * Math.min(1, Math.max(0, frame / 30)));
  for (let y = 0; y < 180; y++) pixels.fill(255, y * 320, y * 320 + edge);
  return pixels;
}

function encode(file, frameAt, format = 'gray', count = 300) {
  const frames = Array.from({ length: count }, (_, i) => frameAt(i));
  ffmpeg([
    '-f', 'rawvideo', '-pix_fmt', format, '-s', '320x180', '-r', '30', '-i', 'pipe:0',
    '-pix_fmt', 'yuv420p', '-c:v', 'mpeg4', '-q:v', '2', '-threads', '1', file,
  ], Buffer.concat(frames));
}

export function generate(root) {
  const inputs = path.join(root, 'inputs');
  const controls = path.join(root, 'controls');
  for (const folder of [inputs, controls]) mkdirSync(folder);
  const input = name => path.join(inputs, name);
  const control = name => path.join(controls, name);

  const slide = i => 5 + Math.round(100 * Math.min(i, 30) / 30);
  encode(input('typography.mp4'), i => card('GO', slide(i)));
  encode(control('up.mp4'), i => card('UP', slide(i)));
  encode(control('late.mp4'), i => card('UP', slide(Math.max(0, i - 8))));

  const stills = ['mandelbrot', 'smptebars', 'testsrc2'].map((source, i) => {
    const file = input(`${'ABC'[i]}.png`);
    ffmpeg(['-f', 'lavfi', '-i', `${source}=s=320x180:r=30`, '-frames:v', '1', file]);
    return ffmpeg(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  });
  const montage = (file, a, b, c, firstCut = 90) =>
    encode(file, i => stills[i < firstCut ? a : i < 180 ? b : c], 'rgb24');
  montage(input('montage.mp4'), 0, 1, 2);
  montage(control('swapped.mp4'), 1, 0, 2);
  montage(control('shifted.mp4'), 0, 1, 2, 102);

  encode(input('repair.mp4'), i => wipe(i - 120));
  encode(control('delayed.mp4'), i => wipe(i - 132));
  encode(control('patch.mp4'), i => wipe(i), 'gray', 42);
  encode(control('short.mp4'), i => wipe(i - 120), 'gray', 296);
  // Quiet bed with short, much louder transients to exercise the limiter after AAC encoding.
  ffmpeg([
    '-f', 'lavfi', '-i',
    'aevalsrc=if(lt(mod(t\\,1)\\,0.01)\\,0.95\\,0.05)*sin(2*PI*880*t):s=48000:d=10',
    control('pulses.wav'),
  ]);
  writeFileSync(input('Scene.tsx'), `import { AbsoluteFill, useCurrentFrame } from 'remotion';

export const Scene = () => {
  const progress = Math.min(1, Math.max(0, (useCurrentFrame() - 132) / 30));
  return <AbsoluteFill style={{ background: 'black' }}>
    <div style={{ height: '100%', width: progress * 320, background: 'white' }} />
  </AbsoluteFill>;
};
`);
  return { inputs, controls };
}

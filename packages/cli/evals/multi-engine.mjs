import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ffmpeg, probe } from './media.mjs';

const EXPECTED_VFX_PRESETS = ['title-3d', 'device-stage', 'filmic-grade'];
const EXPECTED_ROUTE_INTENTS = [
  'motion-graphics',
  'footage-edit',
  'text-behind-subject',
  'hero-3d',
  'filmic-finish',
  'nle-handoff',
];

function decodeRgbFrame(file, width, height) {
  const raw = ffmpeg(['-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  const expectedBytes = width * height * 3;
  if (raw.length < expectedBytes) {
    throw new Error(`Decoded frame too small (${raw.length} < ${expectedBytes}) for ${file}`);
  }
  return raw;
}

function rgbAt(buf, width, x, y) {
  const offset = (y * width + x) * 3;
  return [buf[offset], buf[offset + 1], buf[offset + 2]];
}

function meanRgbDiff(a, b) {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / len;
}

export function gradeBt709Video(
  file,
  { minDuration = 0.5, maxDuration = Number.POSITIVE_INFINITY, expectedWidth, expectedHeight } = {},
) {
  if (!existsSync(file)) return { passed: false, reason: 'missing output file' };
  const streams = probe(file);
  const video = streams.find(s => s.codec_type === 'video');
  if (!video) return { passed: false, reason: 'missing video stream' };
  const duration = Number(video.duration ?? 0);
  const bt709 =
    video.color_space === 'bt709' &&
    video.color_primaries === 'bt709' &&
    video.color_transfer === 'bt709';
  const dimsOk = (!expectedWidth || video.width === expectedWidth) &&
    (!expectedHeight || video.height === expectedHeight);
  const durationOk = Number.isFinite(duration) && duration >= minDuration && duration <= maxDuration;
  const passed = bt709 && dimsOk && durationOk;
  return {
    passed,
    width: video.width,
    height: video.height,
    duration,
    color_space: video.color_space ?? null,
    color_primaries: video.color_primaries ?? null,
    color_transfer: video.color_transfer ?? null,
  };
}

export function gradeOtioExport(raw) {
  try {
    const parsed = JSON.parse(raw);
    const tracks = parsed?.tracks?.children ?? [];
    const clipCount = Array.isArray(tracks)
      ? tracks.reduce((sum, t) => sum + (Array.isArray(t?.children) ? t.children.length : 0), 0)
      : 0;
    const passed = parsed?.OTIO_SCHEMA === 'Timeline.1' && Array.isArray(tracks) && tracks.length >= 1 && clipCount >= 1;
    return { passed, schema: parsed?.OTIO_SCHEMA ?? null, trackCount: tracks.length, clipCount };
  } catch (error) {
    return { passed: false, error: error.message };
  }
}

export function gradeMltExport(raw) {
  const hasRoot = /<mlt\b[^>]*>/.test(raw) && raw.includes('</mlt>');
  const profileMatch = raw.match(/<profile\b[^>]*>/);
  const hasProfile = Boolean(
    profileMatch && /\bwidth="320"/.test(profileMatch[0]) && /\bheight="180"/.test(profileMatch[0]),
  );
  const hasTractor = raw.includes('<tractor') && raw.includes('<playlist');
  const hasClips = /<producer\b/.test(raw) && /<entry\b/.test(raw);
  return { passed: hasRoot && hasProfile && hasTractor && hasClips, hasRoot, hasProfile, hasTractor, hasClips };
}

export function gradeVfxPresets(data) {
  const ids = Array.isArray(data?.presets) ? data.presets.map(p => p?.id) : [];
  const blenderOk = typeof data?.blender?.found === 'boolean';
  const passed = data?.ok === true && blenderOk &&
    EXPECTED_VFX_PRESETS.every(id => ids.includes(id));
  return { passed, ids, blenderFound: data?.blender?.found ?? null };
}

export function gradeRouteReport(data) {
  const recs = Array.isArray(data?.recommendations) ? data.recommendations : [];
  const intents = recs.map(r => r?.intent);
  const allIntents = EXPECTED_ROUTE_INTENTS.every(id => intents.includes(id));
  const wellFormed = recs.every(r =>
    typeof r?.tier === 'string' &&
    typeof r?.engine === 'string' &&
    typeof r?.primarySkill === 'string' &&
    Array.isArray(r?.commands) && r.commands.length > 0,
  );
  const tiersOk = typeof data?.availableTiers?.tier0?.ready === 'boolean' &&
    typeof data?.availableTiers?.tier3?.blender === 'boolean';
  return {
    passed: data?.ok === true && data?.intent === 'all' && allIntents && wellFormed && tiersOk,
    intents,
    tier0Ready: data?.availableTiers?.tier0?.ready ?? null,
  };
}

export function replayMultiEngine(cwd, reference, run, record) {
  const meDir = path.join(cwd, 'multi-engine');
  mkdirSync(path.join(meDir, '.bayaan'), { recursive: true });
  mkdirSync(path.join(meDir, 'out'), { recursive: true });

  // Phase 1: bayaan grade — verify BT.709 tagging, duration bounds, AND real pixel transform
  const gradedPath = path.join(meDir, 'out/graded.mp4');
  const graded = run('grade', reference, '--out', gradedPath, '--contrast', '1.25', '--vignette', '0.4', '--grain', '4');
  if (graded === null) {
    record('multi-engine/grade', false, { unsupported: true, reason: "unknown command 'grade'" });
  } else {
    const check = gradeBt709Video(gradedPath, { minDuration: 9.5, maxDuration: 10.5, expectedWidth: 320, expectedHeight: 180 });
    const diff = check.passed
      ? meanRgbDiff(decodeRgbFrame(reference, 320, 180), decodeRgbFrame(gradedPath, 320, 180))
      : 0;
    const pixelChanged = diff > 1.5;
    record('multi-engine/grade', check.passed && pixelChanged, { ...check, meanPixelDiff: Number(diff.toFixed(2)) });
  }

  // Phase 2: bayaan composite + OTIO/MLT export
  copyFileSync(reference, path.join(meDir, 'ref.mp4'));
  const editConfigPath = path.join(meDir, '.bayaan/edit.json');
  writeFileSync(editConfigPath, JSON.stringify({
    width: 320,
    height: 180,
    fps: 30,
    clips: [
      { id: 'c1', src: 'ref.mp4', inS: 0, outS: 1 },
      { id: 'c2', src: 'ref.mp4', inS: 3, outS: 4 },
    ],
  }, null, 2));
  const compPath = path.join(meDir, 'out/composite.mp4');
  const otioPath = path.join(meDir, 'out/timeline.otio');
  const mltPath = path.join(meDir, 'out/project.kdenlive');
  const comp = run('composite', '--project', 'multi-engine', '--out', 'out/composite.mp4', '--engine', 'ffmpeg');
  if (comp === null) {
    record('multi-engine/composite-export', false, { unsupported: true, reason: "unknown command 'composite'" });
  } else {
    const otio = run('export', 'otio', '--project', 'multi-engine', '--out', 'out/timeline.otio');
    const mlt = run('export', 'mlt', '--project', 'multi-engine', '--out', 'out/project.kdenlive');
    if (otio === null || mlt === null) {
      record('multi-engine/composite-export', false, { unsupported: true, reason: "unknown command 'export'" });
    } else {
      const v = gradeBt709Video(compPath, { minDuration: 1.85, maxDuration: 2.15, expectedWidth: 320, expectedHeight: 180 });
      const o = existsSync(otioPath) ? gradeOtioExport(readFileSync(otioPath, 'utf8')) : { passed: false };
      const m = existsSync(mltPath) ? gradeMltExport(readFileSync(mltPath, 'utf8')) : { passed: false };
      record('multi-engine/composite-export', v.passed && o.passed && m.passed, { video: v, otio: o, mlt: m });
    }
  }

  // Phase 3: bayaan cutout + pixel-verified matte sandwich composite
  // Synthetic high-contrast scene: dark background + bright white center subject box over a solid red middle layer.
  const subjectPath = path.join(meDir, 'subject.mp4');
  const bgPath = path.join(meDir, 'bg.mp4');
  const midPath = path.join(meDir, 'mid.mp4');
  ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=1:r=30',
    '-vf', 'drawbox=x=110:y=40:w=100:h=100:color=white:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', subjectPath,
  ]);
  ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=#102080:s=320x180:d=1:r=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', bgPath,
  ]);
  ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=#cc2222:s=320x180:d=1:r=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', midPath,
  ]);

  const mattePath = path.join(meDir, 'out/matte.mp4');
  const cutout = run('cutout', subjectPath, '--project', 'multi-engine', '--backend', 'luma', '--luma-threshold', '0.1', '--luma-tolerance', '0.15', '--out', 'out/matte.mp4');
  if (cutout === null || comp === null) {
    record('multi-engine/cutout-sandwich', false, {
      unsupported: true,
      reason: cutout === null ? "unknown command 'cutout'" : "unknown command 'composite'",
    });
  } else {
    const matteFrame = existsSync(mattePath) ? decodeRgbFrame(mattePath, 320, 180) : null;
    const matteCenter = matteFrame ? rgbAt(matteFrame, 320, 160, 90)[0] : -1;
    const matteCorner = matteFrame ? rgbAt(matteFrame, 320, 15, 15)[0] : 999;
    const matteOk = matteCenter > 220 && matteCorner < 30;

    writeFileSync(editConfigPath, JSON.stringify({
      width: 320,
      height: 180,
      fps: 30,
      clips: [{ id: 'bg', src: 'bg.mp4', inS: 0, outS: 1 }],
      overlays: [
        { id: 'mid', src: 'mid.mp4', atS: 0, durationS: 1, fit: 'cover' },
        {
          id: 'fg',
          src: 'subject.mp4',
          atS: 0,
          durationS: 1,
          fit: 'cover',
          matte: { src: 'out/matte.mp4' },
        },
      ],
    }, null, 2));
    const sandwichPath = path.join(meDir, 'out/sandwich.mp4');
    const sandwich = run('composite', '--project', 'multi-engine', '--out', 'out/sandwich.mp4', '--engine', 'ffmpeg');
    const sandVideo = sandwich !== null
      ? gradeBt709Video(sandwichPath, { minDuration: 0.9, maxDuration: 1.15, expectedWidth: 320, expectedHeight: 180 })
      : { passed: false };
    const sandFrame = sandVideo.passed ? decodeRgbFrame(sandwichPath, 320, 180) : null;
    const centerRgb = sandFrame ? rgbAt(sandFrame, 320, 160, 90) : [0, 0, 0];
    const cornerRgb = sandFrame ? rgbAt(sandFrame, 320, 15, 15) : [0, 0, 0];
    // Center must show white subject (foreground), corner must show red middle layer (behind subject)
    const sandPixelsOk =
      centerRgb[0] > 200 && centerRgb[1] > 200 && centerRgb[2] > 200 &&
      cornerRgb[0] > 150 && cornerRgb[1] < 80 && cornerRgb[2] < 80;
    record('multi-engine/cutout-sandwich', matteOk && sandVideo.passed && sandPixelsOk, {
      matteCenter,
      matteCorner,
      matteOk,
      sandVideo,
      centerRgb,
      cornerRgb,
      sandPixelsOk,
    });
  }

  // Phase 4: bayaan vfx presets
  const presets = run('vfx', 'presets');
  if (presets === null) {
    record('multi-engine/vfx-presets', false, { unsupported: true, reason: "unknown command 'vfx'" });
  } else {
    const check = gradeVfxPresets(presets);
    record('multi-engine/vfx-presets', check.passed, check);
  }

  // Phase 5: bayaan route capability matrix
  const routed = run('route', '--project', 'multi-engine');
  if (routed === null) {
    record('multi-engine/route-capabilities', false, { unsupported: true, reason: "unknown command 'route'" });
  } else {
    const check = gradeRouteReport(routed);
    record('multi-engine/route-capabilities', check.passed, check);
  }
}

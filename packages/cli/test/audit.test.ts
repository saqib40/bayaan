import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditProject,
  checkRemotionVersions,
  collectDoctorReport,
  exec,
  resolveFfmpeg,
  scanTsxMediaUsages,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let workDir: string;
let shortClip: string;
let longAudio: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'audit-'));
  shortClip = path.join(workDir, 'clip-2s.mp4');
  longAudio = path.join(workDir, 'vo-4s.wav');

  const ffmpeg = await resolveFfmpeg();
  const c = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=25:d=2',
    '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
    shortClip,
  ]);
  if (c.exitCode !== 0) throw new Error(`clip setup failed: ${c.stderr}`);

  const a = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    longAudio,
  ]);
  if (a.exitCode !== 0) throw new Error(`audio setup failed: ${a.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bayaan audit and Remotion version drift (#19)', () => {
  it('detects @remotion/* version mismatches in package.json and node_modules', async () => {
    const proj = path.join(workDir, 'ver-proj');
    mkdirSync(path.join(proj, 'node_modules', 'remotion'), { recursive: true });
    mkdirSync(path.join(proj, 'node_modules', '@remotion', 'google-fonts'), { recursive: true });
    writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ dependencies: { remotion: '4.0.547', '@remotion/cli': '4.0.547', '@remotion/transitions': '4.0.550' } }));
    writeFileSync(path.join(proj, 'node_modules', 'remotion', 'package.json'), JSON.stringify({ name: 'remotion', version: '4.0.547' }));
    writeFileSync(path.join(proj, 'node_modules', '@remotion', 'google-fonts', 'package.json'), JSON.stringify({ name: '@remotion/google-fonts', version: '4.0.550' }));

    const check = checkRemotionVersions(proj);
    expect(check.baseVersion).toBe('4.0.547');
    expect(check.mismatches).toEqual([
      { pkg: '@remotion/google-fonts', version: '4.0.550', expected: '4.0.547', location: 'node_modules' },
      { pkg: '@remotion/transitions', version: '4.0.550', expected: '4.0.547', location: 'package.json' },
    ]);

    const doctor = await collectDoctorReport({ cwd: proj });
    expect(doctor.remotion.mismatches).toHaveLength(2);
  });

  it('scans TSX Sequences and catches EOF overflow, truncated VO, duplicates, audio overlap, and missing assets', async () => {
    const proj = path.join(workDir, 'remotion-proj');
    mkdirSync(path.join(proj, 'src'), { recursive: true });
    mkdirSync(path.join(proj, 'public', 'clips'), { recursive: true });
    mkdirSync(path.join(proj, 'public', 'audio'), { recursive: true });
    const { copyFileSync } = await import('node:fs');
    copyFileSync(shortClip, path.join(proj, 'public', 'clips', 'scene.mp4'));
    copyFileSync(longAudio, path.join(proj, 'public', 'audio', 'vo.wav'));

    writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ dependencies: { remotion: '4.0.547', '@remotion/google-fonts': '4.0.550' } }));
    writeFileSync(path.join(proj, 'src', 'timeline.ts'), 'export const FPS = 25;\n');
    const tsx = [
      'export const Main = () => (',
      '  <>',
      '    <Sequence from={0} durationInFrames={50}>',
      '      <OffthreadVideo src={staticFile("clips/scene.mp4")} startFrom={25} volume={0.5} />',
      '    </Sequence>',
      '    <Sequence from={50} durationInFrames={40}>',
      '      <OffthreadVideo src={staticFile("clips/scene.mp4")} startFrom={30} volume={0.5} />',
      '    </Sequence>',
      '    <Sequence from={0} durationInFrames={50}>',
      '      <Audio src={staticFile("audio/vo.wav")} />',
      '    </Sequence>',
      '    <Sequence from={90} durationInFrames={25}>',
      '      <OffthreadVideo src={staticFile("clips/missing.mp4")} />',
      '    </Sequence>',
      '  </>',
      ');',
    ].join('\n');
    writeFileSync(path.join(proj, 'src', 'Main.tsx'), tsx);

    expect(scanTsxMediaUsages(tsx, 'src/Main.tsx')).toHaveLength(4);

    const res = await auditProject(proj);
    expect(res.ok).toBe(false);
    const codes = new Set(res.findings.map((f) => f.code));
    expect(codes.has('remotion-version-mismatch')).toBe(true);
    expect(codes.has('eof-overflow')).toBe(true);
    expect(codes.has('audio-truncated')).toBe(true);
    expect(codes.has('duplicate-clip')).toBe(true);
    expect(codes.has('audio-overlap')).toBe(true);
    expect(codes.has('asset-missing')).toBe(true);
  }, 30_000);
});

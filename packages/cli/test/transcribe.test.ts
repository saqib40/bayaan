import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildCustomCommandArgv,
  collectDoctorReport,
  ensureEnvExample,
  exec,
  formatTranscriptMarkdown,
  initProject,
  inspectSttReadiness,
  mergeSyncedTranscripts,
  parseDotEnv,
  parseImportedTranscript,
  resolveFfmpeg,
  resolveSttProvider,
  transcribeMedia,
} from '../src/index.js';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoSkills = path.resolve(packageDir, '../../skills');

let workDir: string;
let audioClip: string;

beforeAll(async () => {
  const tmpRoot = path.join(packageDir, '.test-tmp');
  mkdirSync(tmpRoot, { recursive: true });
  workDir = mkdtempSync(path.join(tmpRoot, 'transcribe-'));
  audioClip = path.join(workDir, 'clip.mp4');
  const ffmpeg = await resolveFfmpeg();
  const r = await exec(ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=160x120:r=25:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    audioClip,
  ]);
  if (r.exitCode !== 0) throw new Error(`audio setup failed: ${r.stderr}`);
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('bayaan transcribe & STT readiness (#23)', () => {
  it('writes .env.example in init without overwriting .env and never leaks secrets in doctor/readiness', async () => {
    const proj = path.join(workDir, 'init-env');
    mkdirSync(proj, { recursive: true });
    const existingEnv = 'SARVAM_API_KEY=super-secret-value-123\n';
    writeFileSync(path.join(proj, '.env'), existingEnv);

    await initProject({ dir: proj, agents: 'claude', yes: true }, { cwd: workDir, skillsDir: repoSkills });
    expect(existsSync(path.join(proj, '.env.example'))).toBe(true);
    expect(readFileSync(path.join(proj, '.env'), 'utf8')).toBe(existingEnv);
    expect(await ensureEnvExample(path.join(proj, '.env.example'))).toBe('unchanged');

    const readiness = inspectSttReadiness(proj, { env: {}, findBin: () => undefined });
    expect(readiness.keys.SARVAM_API_KEY).toBe(true);
    expect(JSON.stringify(readiness)).not.toContain('super-secret-value-123');
    expect(resolveSttProvider('auto', readiness)).toBe('sarvam');
    expect(resolveSttProvider('off', readiness)).toBeNull();

    const doc = await collectDoctorReport({ cwd: proj });
    expect(doc.stt).toBeDefined();
    expect(JSON.stringify(doc)).not.toContain('super-secret-value-123');
  });

  it('parses .env, imports SRT/whisper JSON, formats Markdown, and splits custom commands safely', () => {
    expect(parseDotEnv('# comment\nexport FOO="bar"\nBAZ=qux # note\n')).toEqual({ FOO: 'bar', BAZ: 'qux' });

    const fromSrt = parseImportedTranscript(
      '1\n00:00:01,000 --> 00:00:03,500\nHello players\n',
      'cap.srt',
      'clip.mp4',
    );
    expect(fromSrt.segments).toEqual([{ start: 1, end: 3.5, speaker: null, text: 'Hello players', words: [] }]);
    expect(formatTranscriptMarkdown(fromSrt)).toContain('Hello players');

    const fromWhisper = parseImportedTranscript(
      JSON.stringify({ result: { language: 'en' }, transcription: [{ offsets: { from: 500, to: 2500 }, text: ' Test line ' }] }),
      'out.json',
      'clip.mp4',
    );
    expect(fromWhisper.segments[0]).toMatchObject({ start: 0.5, end: 2.5, text: 'Test line' });

    expect(buildCustomCommandArgv('my-stt --in "{input}" --out {output}', { input: '/a b/c.wav', output: '/d/e.json' })).toEqual({
      command: 'my-stt',
      args: ['--in', '/a b/c.wav', '--out', '/d/e.json'],
    });
  });

  it('imports --from srt, skips gracefully when unconfigured, and runs Sarvam REST adapter with mocked fetch', async () => {
    const ws = path.join(workDir, 'run-ws');
    mkdirSync(ws, { recursive: true });
    const srt = path.join(ws, 'ref.srt');
    writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nIntro line\n');

    const imported = await transcribeMedia(audioClip, { from: srt, name: 'intro' }, { cwd: ws });
    expect(imported.skipped).toBe(false);
    expect(imported.provider).toBe('import:srt');
    expect(imported.segments).toBe(1);
    expect(existsSync(path.join(ws, imported.json!))).toBe(true);
    expect(existsSync(path.join(ws, imported.markdown!))).toBe(true);

    const skipped = await transcribeMedia(audioClip, {}, { cwd: ws, env: { PATH: '', BAYAAN_STT_PROVIDER: 'off' } });
    expect(skipped.skipped).toBe(true);
    expect(skipped.message).toMatch(/\.env\.example/);

    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          transcript: 'Welcome back',
          language_code: 'en-IN',
          timestamps: { words: ['Welcome', 'back'], start_time_seconds: [0.1, 0.5], end_time_seconds: [0.4, 0.9] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const sarvamRes = await transcribeMedia(
      audioClip,
      { provider: 'sarvam', name: 'sarvam-test' },
      { cwd: ws, env: { SARVAM_API_KEY: 'test-key' }, fetchFn: mockFetch as unknown as typeof fetch },
    );
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(sarvamRes.provider).toBe('sarvam');
    expect(sarvamRes.segments).toBe(1);
    const written = JSON.parse(readFileSync(path.join(ws, sarvamRes.json!), 'utf8')) as { segments: { text: string; words: unknown[] }[] };
    expect(written.segments[0]?.text).toBe('Welcome back');
    expect(written.segments[0]?.words).toHaveLength(2);
  }, 30_000);

  it('merges synced transcripts onto one master clock via --merge offsets.json', async () => {
    const ws = path.join(workDir, 'merge-ws');
    const txDir = path.join(ws, '.bayaan', 'transcripts');
    const syncDir = path.join(ws, '.bayaan', 'sync');
    mkdirSync(txDir, { recursive: true });
    mkdirSync(syncDir, { recursive: true });

    writeFileSync(
      path.join(txDir, 'master.json'),
      JSON.stringify({
        source: 'master.mp4',
        provider: 'test',
        offsetS: 0,
        language: 'en',
        segments: [
          { start: 0.5, end: 2.0, speaker: '0', text: 'Master opens', words: [] },
          { start: 10.0, end: 12.0, speaker: '0', text: 'Master closes', words: [] },
        ],
      }),
    );
    writeFileSync(
      path.join(txDir, 'pov-two.json'),
      JSON.stringify({
        source: 'pov-two.mp4',
        provider: 'test',
        offsetS: 0,
        language: 'en',
        segments: [{ start: 2.0, end: 4.0, speaker: '1', text: 'POV two reacts', words: [] }],
      }),
    );
    const offsetsPath = path.join(syncDir, 'offsets.json');
    writeFileSync(
      offsetsPath,
      JSON.stringify({
        master: 'master.mp4',
        offsets: [{ file: 'pov-two.mp4', offsetSeconds: 3.5 }],
      }),
    );

    const merged = await mergeSyncedTranscripts(offsetsPath, { cwd: ws });
    expect(merged.provider).toBe('merge');
    expect(merged.segments).toBe(3);
    const json = JSON.parse(readFileSync(path.join(ws, merged.json!), 'utf8')) as {
      segments: { track: string; start: number; text: string }[];
    };
    expect(json.segments.map((s) => `${s.track}@${s.start}:${s.text}`)).toEqual([
      'master@0.5:Master opens',
      'pov-two@5.5:POV two reacts',
      'master@10:Master closes',
    ]);
    const md = readFileSync(path.join(ws, merged.markdown!), 'utf8');
    expect(md).toContain('**[pov-two:1]** POV two reacts');
  });
});

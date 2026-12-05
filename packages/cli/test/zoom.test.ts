import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { zoom } from '../src/commands/zoom.js';
import { BayaanError, ExitCode, createOutput, type ExecFn } from '../src/index.js';
import { findMotionPeak, parseMotionEnergy } from '../src/zoom/energy.js';
import { motionSheetFilter } from '../src/zoom/ffmpeg.js';
import { parseZoomNumber, validateZoomRange, zoomDirName, zoomFrameFileName } from '../src/zoom/range.js';

describe('validateZoomRange', () => {
  it('accepts a range inside the video and reports the expected frame count', () => {
    expect(validateZoomRange({ from: 1.5, to: 2.5, fps: 30 }, 4)).toEqual({ expectedFrames: 30, warnings: [] });
  });

  it.each([
    [{ from: 2, to: 2, fps: 30 }, /less than --to/],
    [{ from: 3, to: 2, fps: 30 }, /less than --to/],
    [{ from: -1, to: 2, fps: 30 }, /--from must be >= 0/],
    [{ from: 1, to: 4.5, fps: 30 }, /beyond the end of the video \(duration 4\.000s\)/],
    [{ from: 1, to: 2, fps: 0.5 }, /--fps must be between 1 and 120/],
    [{ from: 1, to: 2, fps: 121 }, /--fps must be between 1 and 120/],
    [{ from: 1, to: 1.02, fps: 30 }, /fewer than 2 frames/],
  ])('rejects %o as a usage error', (range, message) => {
    const error = (() => {
      try {
        validateZoomRange(range, 4);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(BayaanError);
    expect((error as BayaanError).exitCode).toBe(ExitCode.UsageError);
    expect((error as Error).message).toMatch(message);
  });

  it('allows the fps bounds and a --to equal to the duration', () => {
    expect(validateZoomRange({ from: 0, to: 4, fps: 1 }, 4).expectedFrames).toBe(4);
    expect(validateZoomRange({ from: 3, to: 4, fps: 120 }, 4).expectedFrames).toBe(120);
  });

  it('warns but does not fail when the range extracts more than 600 frames', () => {
    const { expectedFrames, warnings } = validateZoomRange({ from: 0, to: 10, fps: 61 }, 20);

    expect(expectedFrames).toBe(610);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/~610 frames \(> 600\)/);
    expect(validateZoomRange({ from: 0, to: 10, fps: 60 }, 20).warnings).toEqual([]);
  });
});

describe('parseZoomNumber', () => {
  it('parses decimal seconds and rejects non-numeric input', () => {
    expect(parseZoomNumber('from', ' 12.5 ')).toBe(12.5);
    expect(() => parseZoomNumber('from', '')).toThrow(/--from must be a number/);
    expect(() => parseZoomNumber('to', '12s')).toThrow(/--to must be a number \(got "12s"\)/);
  });
});

describe('zoom naming', () => {
  it('names the output directory <from>-<to>@<fps> with millisecond seconds', () => {
    expect(zoomDirName({ from: 12, to: 13.5, fps: 30 })).toBe('12.000-13.500@30');
    expect(zoomDirName({ from: 0.0333333, to: 1, fps: 29.97 })).toBe('0.033-1.000@29.97');
  });

  it('names frames by timestamp so they sort chronologically', () => {
    const names = [9.967, 10, 12.0333].map(zoomFrameFileName);

    expect(names).toEqual(['00009.967.jpg', '00010.000.jpg', '00012.033.jpg']);
    expect([...names].sort()).toEqual(names);
  });
});

describe('parseMotionEnergy', () => {
  const log = [
    'Input #0, image2, from \'frames/%06d.jpg\':',
    '[Parsed_metadata_3 @ 0x7f] frame:0    pts:1       pts_time:0.0333333',
    '[Parsed_metadata_3 @ 0x7f] lavfi.signalstats.YAVG=2.68135',
    '[Parsed_metadata_3 @ 0x7f] frame:1    pts:2       pts_time:0.0666667',
    '[Parsed_metadata_3 @ 0x7f] lavfi.signalstats.YAVG=95.8032',
    '[Parsed_metadata_3 @ 0x7f] frame:2    pts:3       pts_time:0.1',
    '[Parsed_metadata_3 @ 0x7f] lavfi.signalstats.YAVG=0',
    'frame=    1 fps=0.0 q=3.0 Lsize=N/A time=00:00:00.10 bitrate=N/A speed=10x',
  ].join('\r\n');

  it('maps each difference value to the later frame of its pair, leaving the first frame null', () => {
    expect(parseMotionEnergy(log, 30, 4)).toEqual([null, 2.68135, 95.8032, 0]);
  });

  it('leaves frames without a measurement null and ignores out-of-range entries', () => {
    expect(parseMotionEnergy(log, 30, 2)).toEqual([null, 2.68135]);
    expect(parseMotionEnergy('', 30, 3)).toEqual([null, null, null]);
  });

  it('finds the frame with the highest energy', () => {
    expect(findMotionPeak([null, 2.68135, 95.8032, 0])).toEqual({ index: 2, energy: 95.8032 });
    expect(findMotionPeak([null, null])).toBeNull();
  });
});

describe('motionSheetFilter', () => {
  const layout = { cols: 6, rows: 5, thumbWidth: 320 };

  it('labels frames with their source timestamp using quoted, escaped drawtext', () => {
    expect(motionSheetFilter(layout, 12.5)).toContain("drawtext=text='%{pts\\:hms\\:12.5}'");
  });

  it('omits drawtext when labels are disabled', () => {
    expect(motionSheetFilter(layout, null)).toBe('scale=320:-2,tile=6x5:padding=2:color=black');
  });
});

describe('zoom (fake ffmpeg)', () => {
  const workDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.test-tmp/zoom-unit');

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('falls back to an unlabelled motion sheet when drawtext exists but fails (e.g. no font)', async () => {
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, 'clip.mp4'), '');
    const calls: string[][] = [];
    const exec: ExecFn = async (file, args) => {
      calls.push([...args]);
      if (args.includes('-version')) return { exitCode: 0, stdout: `${path.basename(file)} version 7.0`, stderr: '' };
      if (args.includes('-filters')) {
        const filters = ['select', 'tile', 'scale', 'drawtext'].map((name) => ` T.. ${name}  V->V  x`).join('\n');
        return { exitCode: 0, stdout: ` ------\n${filters}`, stderr: '' };
      }
      if (file === 'ffprobe') {
        return { exitCode: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'video' }], format: { duration: '4.0' } }), stderr: '' };
      }
      const target = args.at(-1) ?? '';
      if (target.endsWith('%06d.jpg') && args.includes('-ss')) {
        for (let i = 1; i <= 3; i += 1) await writeFile(target.replace('%06d', String(i).padStart(6, '0')), '');
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (args.some((arg) => arg.includes('drawtext'))) return { exitCode: 1, stdout: '', stderr: 'Cannot find a valid font' };
      return { exitCode: 0, stdout: '', stderr: 'pts_time:0.0333333\nlavfi.signalstats.YAVG=7.5' };
    };

    const result = await zoom('clip.mp4', { from: '1', to: '1.1', fps: '30' }, createOutput({ json: true }), {
      cwd: workDir,
      exec,
      resolve: { env: {}, findOnPath: (name) => name, fileExists: () => true },
    });

    expect(result.labels).toBe(false);
    expect(calls.filter((args) => args.includes('-vf') && args.some((arg) => arg.startsWith('scale='))).map((args) => args.some((arg) => arg.includes('drawtext')))).toEqual([true, false]);
    expect(result.outDir).toBe(path.join(workDir, '.bayaan', 'zoom', '1.000-1.100@30'));
    expect(await readdir(path.join(result.outDir, 'frames'))).toEqual(['00001.000.jpg', '00001.033.jpg', '00001.067.jpg']);
    expect(result.peak).toEqual({ index: 1, timestamp: 1.033, file: 'frames/00001.033.jpg', energy: 7.5 });
  });

  it('refuses a custom --out outside the project before removing anything', async () => {
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, 'clip.mp4'), '');
    const exec: ExecFn = async (file, args) => {
      if (args.includes('-version')) return { exitCode: 0, stdout: `${path.basename(file)} version 7.0`, stderr: '' };
      if (args.includes('-filters')) {
        return { exitCode: 0, stdout: ' ------\n ... select  V->N  x\n ... tile  V->V  x\n ... scale  V->V  x', stderr: '' };
      }
      if (file === 'ffprobe') {
        return { exitCode: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'video' }], format: { duration: '4.0' } }), stderr: '' };
      }
      throw new Error('zoom should not run ffmpeg for a rejected --out');
    };

    await expect(
      zoom('clip.mp4', { from: '1', to: '1.1', fps: '30', out: '../outside' }, createOutput({ json: true }), {
        cwd: workDir,
        exec,
        resolve: { env: {}, findOnPath: (name) => name, fileExists: () => true },
      }),
    ).rejects.toThrow(/--out must be inside the project directory/);
  });
});

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatTimestamp, frameFileName, parseFrameFileName, referenceDir, referenceNameFor, slugify } from '../src/index.js';

describe('slugify / referenceNameFor', () => {
  it.each([
    ['Nike Ad (Final) v2', 'nike-ad-final-v2'],
    ['  --Café Crème--  ', 'cafe-creme'],
    ['my clip; rm -rf ~', 'my-clip-rm-rf'],
    ['../../etc/passwd', 'etc-passwd'],
    ['CON', 'ref-con'],
    ['aux', 'ref-aux'],
    ['COM1', 'ref-com1'],
    ['lpt9', 'ref-lpt9'],
    ['con-artist', 'con-artist'],
  ])('slugifies %j as %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('names a reference after the video file without directory or extension', () => {
    expect(referenceNameFor(path.join('refs', 'Brand Spot.FINAL.mov'))).toBe('brand-spot-final');
  });

  it('falls back to "reference" when the file name has no usable characters', () => {
    expect(referenceNameFor('/videos/★★★.mp4')).toBe('reference');
  });

  it('places references under .bayaan/reference/<name>', () => {
    expect(referenceDir('nike-ad', '/project')).toBe(path.join('/project', '.bayaan', 'reference', 'nike-ad'));
  });
});

describe('frame timestamps', () => {
  it('formats sortable, millisecond-precision frame names', () => {
    expect(frameFileName(12.25)).toBe('t000012.250.jpg');
    expect(formatTimestamp(0.1 + 0.2)).toBe('000000.300');
    expect(formatTimestamp(3599.9996)).toBe('003600.000');
  });

  it('round-trips frame names back to seconds', () => {
    expect(parseFrameFileName('t000012.250.jpg')).toBe(12.25);
    expect(parseFrameFileName('000012.jpg')).toBeUndefined();
  });

  it('rejects negative timestamps', () => {
    expect(() => formatTimestamp(-1)).toThrow(RangeError);
  });
});

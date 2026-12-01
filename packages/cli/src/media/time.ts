/** Rounds seconds to millisecond precision, avoiding floating point noise such as 0.30000000000000004. */
export function roundSeconds(seconds: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(seconds * factor) / factor;
}

/** Formats seconds as a sortable, filename-safe timestamp: 12.25 → "000012.250". */
export function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError(`Invalid timestamp: ${seconds}`);
  const millis = Math.round(seconds * 1000);
  const whole = Math.floor(millis / 1000);
  const fraction = millis % 1000;
  return `${String(whole).padStart(6, '0')}.${String(fraction).padStart(3, '0')}`;
}

/** File name for a frame captured at `seconds`: 12.25 → "t000012.250.jpg". */
export function frameFileName(seconds: number, extension = 'jpg'): string {
  return `t${formatTimestamp(seconds)}.${extension}`;
}

/** Inverse of {@link frameFileName}; returns undefined for names that do not match. */
export function parseFrameFileName(fileName: string): number | undefined {
  const match = /^t(\d+)\.(\d{3})\.[a-z0-9]+$/i.exec(fileName);
  if (!match) return undefined;
  return Number(match[1]) + Number(match[2]) / 1000;
}

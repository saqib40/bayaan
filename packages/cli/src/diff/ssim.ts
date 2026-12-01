/**
 * Parses the `stats_file` written by ffmpeg's `ssim` filter (`n:1 Y:0.93 [U:… V:…] All:0.94 (12.3)` per frame)
 * into per-frame SSIM values indexed from 0. Uses `All`, falling back to `Y`; frames without a value are null.
 */
export function parseSsimStats(text: string): (number | null)[] {
  const values: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const n = /(?:^|\s)n:(\d+)/.exec(line);
    if (!n?.[1]) continue;
    const all = /\bAll:(-?[\d.]+(?:e[-+]?\d+)?)/i.exec(line) ?? /\bY:(-?[\d.]+(?:e[-+]?\d+)?)/.exec(line);
    const value = Number(all?.[1]);
    if (all && Number.isFinite(value)) values[Number(n[1]) - 1] = value;
  }
  return Array.from(values, (value) => value ?? null);
}

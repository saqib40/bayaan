/** One frame reported by ffmpeg's `metadata=print` / `ametadata=print` (or `showinfo`) filters. */
export interface MetadataFrame {
  frame: number;
  ptsTime: number;
  values: Record<string, string>;
}

const FRAME_LINE = /(?:^|\s)(?:frame|n):\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:\s*(-?[\d.]+(?:e-?\d+)?)/;
const VALUE_LINE = /^([A-Za-z_][\w.]*)=(.*)$/;

/**
 * Parses `metadata=print` / `ametadata=print` output, written either to a file/stdout or to the log
 * (where lines carry a `[Parsed_metadata_1 @ 0x…]` prefix). `showinfo` lines are recognised too.
 */
export function parseMetadataPrint(text: string): MetadataFrame[] {
  const frames: MetadataFrame[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\[[^\]]*\]\s*/, '').trim();
    if (!line) continue;
    const frameMatch = FRAME_LINE.exec(line);
    if (frameMatch) {
      // Null prototype: ffmpeg keys such as `__proto__` stay ordinary data.
      frames.push({ frame: Number(frameMatch[1]), ptsTime: Number(frameMatch[2]), values: Object.create(null) as Record<string, string> });
      continue;
    }
    const valueMatch = VALUE_LINE.exec(line);
    const current = frames.at(-1);
    if (valueMatch && current) current.values[valueMatch[1] as string] = valueMatch[2] as string;
  }
  return frames;
}

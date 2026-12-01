/**
 * Parses `metadata=mode=print:key=lavfi.signalstats.YAVG` log output produced after
 * `tblend=all_mode=difference` into per-frame motion energy.
 *
 * tblend emits one frame per consecutive pair, stamped with the later frame's pts, so the
 * returned array has `frameCount` entries where entry `i` is the mean absolute luma
 * difference between frame `i - 1` and frame `i`. Entry 0 (no predecessor) is `null`.
 */
export function parseMotionEnergy(log: string, fps: number, frameCount: number): (number | null)[] {
  const energy: (number | null)[] = Array.from({ length: frameCount }, () => null);
  let index: number | undefined;
  for (const line of log.split(/\r?\n/)) {
    const pts = /\bpts_time:(-?[\d.]+(?:e[-+]?\d+)?)/i.exec(line);
    if (pts?.[1] !== undefined) {
      index = Math.round(Number(pts[1]) * fps);
      continue;
    }
    const value = /lavfi\.signalstats\.YAVG=(-?[\d.]+(?:e[-+]?\d+)?)/i.exec(line);
    if (value?.[1] !== undefined && index !== undefined) {
      if (index >= 1 && index < frameCount) energy[index] = Number(value[1]);
      index = undefined;
    }
  }
  return energy;
}

export interface MotionPeak {
  index: number;
  energy: number;
}

/** Frame with the highest motion energy, or null when no energy was measured. */
export function findMotionPeak(energy: readonly (number | null)[]): MotionPeak | null {
  let peak: MotionPeak | null = null;
  for (const [index, value] of energy.entries()) {
    if (value !== null && (peak === null || value > peak.energy)) peak = { index, energy: value };
  }
  return peak;
}

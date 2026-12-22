import { z } from 'zod';
import { measureAudioLoudness } from '../analysis/inspect-qa.js';
import { BayaanError } from '../errors.js';
import { runFfmpeg, type MediaTools } from '../media/tools.js';
import { buildLoudnormFilter } from '../render/splice.js';

export const masterSchema = z.strictObject({
  targetLufs: z.number().min(-70).max(-5),
  truePeakDb: z.number().min(-9).max(0),
});
export const measurementSchema = z.object({
  integratedLufs: z.number(),
  truePeakDbfs: z.number(),
  passes: z.number().int(),
});

/** Encode from the original on every attempt. Never publish an unverified intermediate. */
export async function masterAudio(
  tools: MediaTools, args: string[], output: string, stream: number,
  target: z.infer<typeof masterSchema>, warnings: string[], samples: number,
) {
  const { targetLufs, truePeakDb } = target;
  let gain = 0;
  let headroom = 0.3;
  for (let passes = 1; passes <= 5; passes++) {
    const filter = [
      `atrim=end=${samples / 48000}`,
      buildLoudnormFilter(targetLufs, truePeakDb, gain, headroom),
      `apad=whole_len=${samples}`, `atrim=end_sample=${samples}`,
    ].join(',');
    await runFfmpeg(tools, [...args, '-af', filter, output], 'mastering audio');
    const { integratedLufs, truePeakDbfs } = await measureAudioLoudness(tools, output, stream);
    if (integratedLufs === null || truePeakDbfs === null) {
      throw new BayaanError('Cannot verify loudness and peak of mastered audio. Check for a silent or missing track.');
    }
    // ebur128 prints tenths. Require a margin for rounding and codec overshoot.
    const safe = truePeakDbfs <= truePeakDb - 0.05;
    const delta = targetLufs - integratedLufs;
    if (safe && (Math.abs(delta) <= 0.5 || passes >= 4)) {
      if (Math.abs(delta) > 0.5) warnings.push(`Measured ${integratedLufs} LUFS, outside ${targetLufs} ± 0.5 LUFS; peak safety takes priority.`);
      return { integratedLufs, truePeakDbfs, passes };
    }
    if (!safe) headroom += truePeakDbfs - truePeakDb + 0.3;
    if (passes < 4) gain = Math.max(-24, Math.min(24, gain + delta));
  }
  throw new BayaanError(`Could not verify a true peak below ${truePeakDb} dBTP after five passes; output not replaced.`);
}

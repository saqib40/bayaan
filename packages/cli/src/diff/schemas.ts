import { z } from 'zod';

/** Zod mirrors of the `diff` / `check` result types; test/contract.test.ts asserts they match the TypeScript types. */

const componentNameSchema = z.enum(['cuts', 'motion', 'luma', 'palette', 'ssim']);

export const driftWeightsSchema = z.object({
  cuts: z.number(),
  motion: z.number(),
  luma: z.number(),
  palette: z.number(),
  ssim: z.number(),
});

export const windowScoreSchema = z.object({
  from: z.number(),
  to: z.number(),
  score: z.number(),
  main: componentNameSchema,
  components: z.object({
    cuts: z.object({
      score: z.number(),
      matched: z.number(),
      missing: z.number(),
      extra: z.number(),
      maxAbsOffset: z.number().nullable(),
    }),
    motion: z.object({
      score: z.number(),
      correlation: z.number().nullable(),
      meanAbsDelta: z.number(),
      refMean: z.number(),
      renderMean: z.number(),
    }),
    luma: z.object({
      score: z.number(),
      correlation: z.number().nullable(),
      changeCorrelation: z.number().nullable(),
      meanAbsDelta: z.number(),
      refMean: z.number(),
      renderMean: z.number(),
    }),
    palette: z.object({
      score: z.number(),
      changeCorrelation: z.number().nullable(),
      meanDistance: z.number(),
    }),
    ssim: z.object({ score: z.number(), mean: z.number().nullable(), min: z.number().nullable() }),
  }),
});

export const rankedWindowSchema = windowScoreSchema.extend({ start: z.number(), end: z.number() });

export const cutEventSchema = z.object({
  status: z.enum(['matched', 'missing', 'extra']),
  ref: z.number().nullable(),
  render: z.number().nullable(),
  offset: z.number().nullable(),
  penalty: z.number(),
});

export const hintSchema = z.object({
  kind: z.enum(['cut', 'motion', 'luma', 'palette']),
  from: z.number(),
  to: z.number(),
  severity: z.number(),
  message: z.string(),
});

export const seriesRowSchema = z.object({
  t: z.number(),
  refEnergy: z.number().nullable(),
  renderEnergy: z.number().nullable(),
  refLuma: z.number(),
  renderLuma: z.number(),
  refColour: z.string(),
  renderColour: z.string(),
  ssim: z.number().nullable(),
});

export const reportImageSchema = z.object({ file: z.string(), from: z.number(), to: z.number() });

export const compareSourcesSchema = z.object({
  reference: z.object({ name: z.string().nullable(), video: z.string(), duration: z.number() }),
  render: z.object({ kind: z.enum(['video', 'project']), video: z.string() }),
});

const resultEnvelopeSchema = z.object({
  ok: z.literal(true),
  outDir: z.string(),
  files: z.object({ metrics: z.string(), report: z.string() }),
});

export const diffMetricsSchema = z.object({
  version: z.literal(1),
  command: z.literal('diff'),
  range: z.object({ from: z.number(), to: z.number() }),
  fps: z.number(),
  threshold: z.number(),
  weights: driftWeightsSchema,
  score: z.number(),
  drift: z.boolean(),
  ...compareSourcesSchema.shape,
  window: windowScoreSchema,
  subWindows: z.array(windowScoreSchema),
  cuts: z.array(cutEventSchema),
  hints: z.array(hintSchema),
  images: z.array(reportImageSchema),
  labels: z.boolean(),
  notes: z.array(z.string()),
  next: z.array(z.string()),
  series: z.array(seriesRowSchema),
});

export const diffResultSchema = diffMetricsSchema.extend(resultEnvelopeSchema.shape);

export const checkWindowSchema = rankedWindowSchema.extend({ hints: z.array(hintSchema), next: z.array(z.string()) });

export const checkMetricsSchema = z.object({
  version: z.literal(1),
  command: z.literal('check'),
  range: z.object({ from: z.number(), to: z.number() }),
  fps: z.number(),
  window: z.number(),
  step: z.number(),
  threshold: z.number(),
  weights: driftWeightsSchema,
  score: z.number(),
  drift: z.boolean(),
  overThreshold: z.number(),
  ...compareSourcesSchema.shape,
  overall: windowScoreSchema,
  top: z.array(checkWindowSchema),
  windows: z.array(rankedWindowSchema),
  cuts: z.array(cutEventSchema),
  notes: z.array(z.string()),
  series: z.array(seriesRowSchema),
});

export const checkResultSchema = checkMetricsSchema.extend(resultEnvelopeSchema.shape);

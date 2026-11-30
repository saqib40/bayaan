export { ExitCode, BayaanError, MissingDependencyError, type ExitCodeValue } from './errors.js';
export {
  REQUIRED_FILTERS,
  OPTIONAL_FILTERS,
  ENV_VARS,
  resolveBinary,
  resolveFfmpeg,
  resolveFfprobe,
  findOnPath,
  checkFilters,
  type ResolvedBinary,
  type ResolveDeps,
  type BinarySource,
  type ToolName,
} from './ffmpeg/resolve.js';
export { createExec, exec, formatCommand, type ExecFn, type ExecResult, type SpawnFn } from './ffmpeg/run.js';
export { createOutput, type Output } from './output.js';
export { collectDoctorReport, doctorReportSchema, runDoctor, type DoctorReport } from './commands/doctor.js';
export { zoom, runZoom, zoomMetaSchema, zoomResultSchema, type ZoomMeta, type ZoomResult, type ZoomOptions } from './commands/zoom.js';
export {
  analyzeVideo,
  runAnalyze,
  analyzeOptionsSchema,
  analyzeResultSchema,
  metaFileSchema,
  type AnalyzeOptions,
  type AnalyzeResult,
  type MetaFile,
} from './commands/analyze.js';
export {
  scaffoldProject,
  runNew,
  assertWritableTarget,
  newResultSchema,
  REMOTION_LICENSE_NOTICE,
  REMOTION_LICENSE_URL,
  type NewOptions,
  type NewResult,
} from './commands/new.js';
export {
  renderRange,
  runRenderRange,
  renderRangeMetaSchema,
  renderRangeResultSchema,
  DEFAULT_ENTRY,
  type RenderRangeOptions,
  type RenderRangeDeps,
  type RenderRangeMeta,
  type RenderRangeResult,
} from './commands/render-range.js';
export {
  planRenderFrames,
  compositionFrameAt,
  validateRenderRange,
  renderDirName,
  frameSelection,
  parseCompositions,
  selectComposition,
  type CompositionInfo,
  type PlannedFrame,
  type RenderRange,
} from './render/range.js';
export { resolveRemotionCli, renderArgs, compositionsArgs, type RemotionCli, type RemotionCliLookup } from './render/remotion.js';
export { buildTimeline, compositionFps, sceneId, type Timeline, type TimelineScene } from './scaffold/timeline.js';
export {
  renderTemplate,
  renderProject,
  compositionIdFor,
  themeColors,
  PROJECT_TEMPLATES,
  TEMPLATES_DIR,
  type ScaffoldModel,
} from './scaffold/templates.js';
export { resolveReference, loadReference, type ResolvedReference, type ReferenceData } from './scaffold/reference.js';
export { parseSceneCuts, buildScenes, detectScenes, scenesFileSchema, type Scene, type SceneCut, type ScenesFile } from './analysis/scenes.js';
export { parseEnvelope, pickOnsets, estimateBpm, detectBeats, beatsFileSchema, type Beat, type BeatsFile, type EnvelopePoint } from './analysis/beats.js';
export { dominantColors, buildPalette, sampleFrames, paletteFileSchema, type PaletteColor, type PaletteFile, type SampledFrame } from './analysis/palette.js';
export { parseProbeOutput, parseFrameRate, probeMedia, mediaInfoSchema, type MediaInfo } from './media/probe.js';
export { parseMetadataPrint, type MetadataFrame } from './media/metadata.js';
export { extractFrames, type ExtractFramesOptions, type ExtractedFrame } from './media/frames.js';
export { buildContactSheet, contactSheetLayout, type ContactSheetLayout, type ContactSheetOptions } from './media/contact-sheet.js';
export { formatTimestamp, frameFileName, parseFrameFileName, roundSeconds } from './media/time.js';
export { runFfmpeg, type MediaTools } from './media/tools.js';
export { WORKSPACE_DIR, workspaceRoot, referenceDir, referenceNameFor, slugify, displayPath } from './workspace.js';

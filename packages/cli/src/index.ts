export { ExitCode, BayaanError, MissingDependencyError, errorResultSchema, type ExitCodeValue } from './errors.js';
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
export {
  createExec,
  exec,
  formatCommand,
  DEFAULT_MAX_BUFFER_BYTES,
  DEFAULT_TIMEOUT_MS,
  type ExecFn,
  type ExecResult,
  type ExecOptions,
  type SpawnFn,
} from './ffmpeg/run.js';
export { assertNoSymlinkWithin, assertNoSymlinksInTree, isWithin } from './safety.js';
export { flattenText } from './text.js';
export { createOutput, type Output } from './output.js';
export { profileAudio, audioProfileSchema, type AudioProfile } from './audio/profile.js';
export { searchMusic, searchSfx, musicSearchSchema, sfxSearchSchema, type MusicSearch } from './audio/search.js';
export { isSampleSfxCue, renderSfx, renderSfxStem, sfxSchema, type SfxCue, type SampleSfxCue, type SynthSfxCue, type SampleLoader } from './audio/sfx.js';
export { buildAudio, editGraphToAudioTimeline, audioBuildSchema, audioConfigSchema } from './commands/audio-build.js';
export {
  gradeVideo,
  runGrade,
  validateCubeLut,
  buildGradeFilterGraph,
  gradeResultSchema,
  type GradeOptions,
  type GradeResult,
  type GradeDeps,
  type ValidatedCubeLut,
  type GradeFilterGraph,
} from './commands/grade.js';
export {
  DEFAULT_EDIT_CONFIG,
  editGraphSchema,
  editClipSchema,
  editOverlaySchema,
  editMatteSchema,
  editAudioSchema,
  editTransitionSchema,
  resolveEditGraph,
  loadEditGraph,
  type EditGraph,
  type EditGraphInput,
  type EditClip,
  type EditOverlay,
  type EditMatte,
  type EditTransition,
  type ResolvedEdit,
  type ResolvedClip,
  type ResolvedOverlay,
  type ResolvedMatte,
} from './edit/schema.js';
export {
  buildMatteCommandArgv,
  recommendedRvmDownsample,
  detectMattingCapabilities,
  mattingReportSchema,
  RVM_ONNX_PYTHON_SCRIPT,
  type MatteCommandVars,
  type MattingReport,
  type MattingDetectDeps,
} from './matting/rvm.js';
export {
  generateCutout,
  runCutout,
  normalizeKeyColor,
  buildKeyMatteFilter,
  computeSubjectBboxFromGrayFrame,
  selectSubjectBboxTimestamps,
  aggregateSubjectBboxes,
  cutoutSafeZoneSchema,
  cutoutSubjectBboxSchema,
  cutoutResultSchema,
  type CutoutBackend,
  type ResolvedCutoutBackend,
  type DespillMode,
  type CutoutSafeZone,
  type CutoutOptions,
  type CutoutSubjectBbox,
  type CutoutResult,
  type CutoutDeps,
} from './commands/cutout.js';
export { buildOtioTimeline, type OtioExportOptions } from './edit/otio.js';
export { buildMltXml, type MltExportOptions } from './edit/mlt.js';
export {
  detectMelt,
  detectKdenlive,
  detectBlender,
  detectEngines,
  engineStatusSchema,
  enginesReportSchema,
  type EngineStatus,
  type EnginesReport,
  type EngineDetectDeps,
} from './engines/detect.js';
export {
  BROWSER_ENV_VAR,
  PUPPETEER_BROWSER_ENV_VAR,
  browserReportSchema,
  parseLddMissingLibs,
  resolveBrowserExecutable,
  detectBrowser,
  type BrowserReport,
  type BrowserDetectDeps,
  type ResolveBrowserExecutableOptions,
} from './engines/browser.js';
export {
  VFX_PRESETS,
  VFX_PRESET_IDS,
  VFX_TITLE_MATERIALS,
  VFX_DEVICE_FRAMINGS,
  VFX_DEVICE_LIGHTINGS,
  VFX_RENDER_ENGINES,
  BLENDER_VFX_DRIVER_SCRIPT,
  vfxPresetInfoSchema,
  vfxJobConfigSchema,
  parseHexToLinearRgb,
  parseBlenderMajorVersion,
  buildBlenderArgs,
  type VfxPresetId,
  type VfxTitleMaterial,
  type VfxDeviceFraming,
  type VfxDeviceLighting,
  type VfxRenderEngine,
  type VfxPresetInfo,
  type VfxJobConfig,
} from './vfx/blender.js';
export {
  listVfxPresets,
  renderVfx,
  runVfxPresets,
  runVfxRender,
  vfxPresetsResultSchema,
  vfxRenderResultSchema,
  type VfxRenderOptions,
  type VfxDeps,
  type VfxPresetsResult,
  type VfxRenderResult,
} from './commands/vfx.js';
export {
  ROUTING_INTENTS,
  routingTierSchema,
  routeRecommendationSchema,
  availableTiersSchema,
  routeResultSchema,
  snapshotFromDoctor,
  parseRoutingIntent,
  planCapabilityRoute,
  type RoutingIntent,
  type RoutingTier,
  type RouteRecommendation,
  type AvailableTiers,
  type RouteResult,
  type CapabilitySnapshot,
} from './routing/capabilities.js';
export { routeCapabilities, runRoute, type RouteOptions } from './commands/route.js';
export {
  exportOtio,
  exportMlt,
  runExportOtio,
  runExportMlt,
  bakedMatteEntrySchema,
  exportOtioResultSchema,
  exportMltResultSchema,
  exportEditResultSchema,
  type ExportEditOptions,
  type ExportOtioResult,
  type ExportMltResult,
  type ExportEditResult,
  type ExportEditDeps,
} from './commands/export.js';
export {
  detectMediaBeats,
  runBeats,
  beatsCommandResultSchema,
  type BeatsOptions,
  type BeatsDeps,
  type BeatsCommandResult,
} from './commands/beats.js';
export {
  renderOverlay,
  runRenderOverlay,
  overlayRenderArgs,
  renderOverlayResultSchema,
  type OverlayCodec,
  type RenderOverlayOptions,
  type RenderOverlayResult,
  type RenderOverlayDeps,
} from './commands/render-overlay.js';
export {
  compositeEdit,
  runComposite,
  buildCompositeFilterGraph,
  parseBeatsJson,
  parseSnapTolerance,
  parseLoudnorm,
  DEFAULT_COMPOSITE_LOUDNORM_LUFS,
  snapEditCutsToBeats,
  loadAndSnapEditBeats,
  snappedCutSchema,
  compositeResultSchema,
  type BeatPoint,
  type SnappedCut,
  type CompositeEngine,
  type CompositeOptions,
  type CompositeFilterGraphOptions,
  type LoadAndSnapEditBeatsOptions,
  type CompositeResult,
  type CompositeDeps,
  type CompositeGraphResult,
} from './commands/composite.js';
export {
  retimeTimeline, retimeResultSchema, type RetimeOptions,
  rollTimeline, rollResultSchema, type RollOptions,
} from './commands/timeline-retime.js';
export { planRipple, type RipplePlan, planRoll, type RollPlan } from './timeline/ripple.js';
export { collectDoctorReport, doctorReportSchema, runDoctor, type DoctorReport } from './commands/doctor.js';
export {
  initProject,
  runInit,
  initResultSchema,
  parseAgentAnswer,
  type InitOptions,
  type InitResult,
  type InitDeps,
  type AgentPrompt,
} from './commands/init.js';
export {
  AGENT_TARGETS,
  AGENT_IDS,
  DEFAULT_AGENTS,
  agentTarget,
  parseAgentList,
  detectAgents,
  type AgentId,
  type AgentTarget,
} from './init/agents.js';
export {
  resolveSkillsDir,
  loadSkills,
  planSkillFiles,
  skillToCursorRule,
  parseSkillMarkdown,
  writeIfChanged,
  SKILL_PREFIX,
  type SkillSource,
  type PlannedFile,
  type FileStatus,
} from './init/skills.js';
export { ensureGitignore, GITIGNORE_ENTRIES, type GitignoreResult } from './init/gitignore.js';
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
  compareEntrySchema,
  compareReferences,
  compareResultSchema,
  formatCompareTable,
  runCompare,
  type CompareEntry,
  type CompareResult,
} from './commands/compare.js';
export {
  inspectVideo,
  runInspect,
  inspectResultSchema,
  DEFAULT_INSPECT_TILES,
  DEFAULT_INSPECT_COLUMNS,
  type InspectOptions,
  type InspectResult,
  type InspectDeps,
} from './commands/inspect.js';
export { cropBoxSchema, detectCropBox, parseCropDetect, type CropBox } from './analysis/crop.js';
export { analyzeAudioDynamics, type AudioDynamics, type AudioSilence, type AudioSwell } from './analysis/beats.js';
export {
  DEFAULT_MAX_TRUE_PEAK_DBFS,
  DEFAULT_TARGET_LUFS,
  analyzeCutAudioAlignment,
  analyzeEditorialPacing,
  analyzeMotionRanges,
  detectEdgeSeams,
  evaluateLoudnessWarnings,
  inspectEdgeSeams,
  measureAudioLoudness,
  parseEbur128Summary,
  summarizeMotionSamples,
  audioLoudnessSchema,
  editorialPacingSchema,
  motionAnalysisSchema,
  edgeSeamSchema,
  audioSyncSchema,
  type AudioLoudness,
  type AudioSyncSummary,
  type EdgeSeam,
  type EditorialPacing,
  type MotionAnalysis,
  type MotionSample,
  type TimeSpan,
} from './analysis/inspect-qa.js';
export {
  annotateSheetWithBitmapLabels,
  formatBadgeTimestamp,
  formatZoomBadgeTimestamp,
  stampLabelBadges,
  tileBadgeOrigin,
  type GridGeometry,
  type TileLabelBadge,
} from './media/bitmap-labels.js';
export {
  buildContactSheet,
  buildFastSeekContactSheet,
  contactSheetLayout,
  gridPosition,
  type ContactSheetLayout,
  type ContactSheetOptions,
  type FastSeekSheetOptions,
} from './media/contact-sheet.js';
export { parseSubtitles, buildLyricsTimeline, renderLyricsModule, type ParsedCue, type TimelineLyricCue, type VocalPause } from './scaffold/subtitles.js';
export {
  profileTracks,
  runTracks,
  trackProfileSchema,
  tracksResultSchema,
  type TrackProfile,
  type TracksResult,
  type TracksDeps,
} from './commands/tracks.js';
export {
  syncFootage,
  runSync,
  syncEntrySchema,
  syncResultSchema,
  type SyncEntry,
  type SyncOptions,
  type SyncResult,
  type SyncDeps,
} from './commands/sync.js';
export {
  ENVELOPE_RATE,
  SYNC_SAMPLE_RATE,
  computeTrackMetrics,
  extractMonoPcm,
  fftCrossCorrelate,
  matchPhraseAnchors,
  pearsonCorrelation,
  probeAudioStreams,
  type CrossCorrelationResult,
  type PhraseAnchorResult,
  type ProbedAudioStream,
  type TrackMetrics,
} from './sync/audio-dsp.js';
export {
  mergeSyncedTranscripts,
  transcribeMedia,
  runTranscribe,
  transcribeResultSchema,
  type TranscribeOptions,
  type TranscribeResult,
  type TranscribeDeps,
} from './commands/transcribe.js';
export {
  ENV_EXAMPLE_CONTENT,
  STT_ENV_KEYS,
  STT_PROVIDERS,
  ensureEnvExample,
  inspectSttReadiness,
  loadProjectEnv,
  parseDotEnv,
  resolveSttProvider,
  sttReadinessSchema,
  type ResolvedSttProvider,
  type SttProviderOption,
  type SttReadiness,
} from './stt/env.js';
export {
  buildCustomCommandArgv,
  extractWhisperTokensToWords,
  formatMergedTimelineMarkdown,
  formatTranscriptMarkdown,
  mergeTranscriptsToTimeline,
  mergedSegmentSchema,
  mergedTimelineSchema,
  parseImportedTranscript,
  transcriptSchema,
  transcriptSegmentSchema,
  transcriptWordSchema,
  type MergedSegment,
  type MergedTimeline,
  type Transcript,
  type TranscriptSegment,
  type TranscriptWord,
  type WhisperCppToken,
} from './stt/transcript.js';
export {
  compareCaptionsToTranscript,
  loadProjectCaptionCues,
  parseLyricsModuleCues,
  wordOverlapSimilarity,
  type CaptionComparison,
  type CaptionCueRef,
} from './audit/caption-check.js';
export {
  auditProject,
  runAudit,
  auditFindingSchema,
  auditResultSchema,
  type AuditFinding,
  type AuditOptions,
  type AuditResult,
  type AuditDeps,
} from './commands/audit.js';
export { checkRemotionVersions, remotionVersionCheckSchema, versionMismatchSchema, type RemotionVersionCheck, type VersionMismatch } from './audit/remotion-versions.js';
export { detectProjectFps, evalSimpleNumericExpr, scanProjectMedia, scanTsxMediaUsages, type MediaTag, type MediaUsage } from './audit/tsx-scan.js';
export {
  remuxAudio,
  runRemuxAudio,
  remuxAudioResultSchema,
  type RemuxAudioOptions,
  type RemuxAudioResult,
  type RemuxAudioDeps,
} from './commands/remux-audio.js';
export {
  patchVideo,
  runPatch,
  patchResultSchema,
  type PatchOptions,
  type PatchResult,
  type PatchDeps,
} from './commands/patch.js';
export {
  assertCompositionMatchesVideo,
  buildLoudnormFilter,
  buildPatchFilterComplex,
  parseFrameRange,
  probeExactVideo,
  type ExactVideoInfo,
} from './render/splice.js';
export {
  startProject,
  runStart,
  buildAgentPrompt,
  startResultSchema,
  type StartOptions,
  type StartResult,
  type StartDeps,
} from './commands/start.js';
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
export { formatTimestamp, frameFileName, parseFrameFileName, roundSeconds } from './media/time.js';
export { runFfmpeg, type MediaTools } from './media/tools.js';
export {
  WORKSPACE_DIR,
  SOURCE_SIDECAR,
  workspaceRoot,
  referenceDir,
  referenceNameFor,
  slugify,
  displayPath,
  resolveRecordedSource,
} from './workspace.js';
export { resolveReferenceSource } from './reference-source.js';
export { diffRange, runDiff, DEFAULT_DIFF_FPS, type DiffOptions, type DiffResult, type DiffMetrics } from './commands/diff.js';
export { checkVideo, runCheck, DEFAULT_CHECK_FPS, DEFAULT_CHECK_WINDOW, type CheckOptions, type CheckResult, type CheckMetrics } from './commands/check.js';
export { matchCuts, mergeCuts, cutPenalty, STRONG_CUT_SCORE, WEAK_CUT_SCORE, type CutEvent, type CutStatus, type DetectedCut } from './diff/cuts.js';
export {
  scoreWindow,
  rankWindows,
  slidingWindows,
  distinctWindows,
  pearson,
  DEFAULT_WEIGHTS,
  DEFAULT_DIFF_THRESHOLD,
  DEFAULT_CHECK_THRESHOLD,
  type Signals,
  type WindowScore,
  type RankedWindow,
  type DriftWeights,
  type ComponentName,
} from './diff/metrics.js';
export { findHints, type Hint } from './diff/hints.js';
export { buildSeries, signalFps, colourDistance, type SignalSeries } from './diff/signals.js';
export { parseSsimStats } from './diff/ssim.js';
export {
  diffResultSchema,
  diffMetricsSchema,
  checkResultSchema,
  checkMetricsSchema,
  checkWindowSchema,
  windowScoreSchema,
  rankedWindowSchema,
  cutEventSchema,
  hintSchema,
  seriesRowSchema,
  driftWeightsSchema,
} from './diff/schemas.js';
export { renderDiffReport, renderCheckReport, type DiffReportModel, type CheckReportModel } from './diff/report.js';

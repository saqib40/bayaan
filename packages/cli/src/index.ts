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

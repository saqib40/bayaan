# bayaan

## 0.2.0

### Minor Changes

- 61adf79: Add `bayaan start <video> [dir]` for one-command onboarding (`analyze` + `new` + `init`, plus optional `--install`), reject HTTP(S) URLs with an actionable local-file error, parallelize independent `analyze` ffmpeg passes, add fast-cut / zero-cut / content-only diagnostic tips in `analyze` and `check`, and improve README onboarding ergonomics.

## 0.1.1

### Patch Changes

- 469ac86: Harden filesystem and process handling: refuse writes/deletes through symlinks, preserve user files on `new --force`, bound subprocesses, keep report paths inside code spans, store the absolute reference path in an ignored sidecar, and publish with npm Trusted Publishing.

## 0.1.0

### Minor Changes

- daa4b6b: Initial release (0.1.0): `doctor`, `init`, `analyze`, `zoom`, `new`, `render-range`, `diff` and `check` commands with `--json` output, bundled ffmpeg/ffprobe fallback, a Remotion project template, and agent skills installed by `bayaan init` for Claude Code, GitHub Copilot, Cursor and OpenCode.

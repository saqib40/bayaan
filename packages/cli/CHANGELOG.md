# bayaan

## 0.5.1

### Patch Changes

- 5049628: Fix `bayaan compare` crashing with `command.optsWithGlobals is not a function` (#32), surface field-level schema errors and expected shape hints for `.bayaan/audio-licenses.json`, add 1–2 keyword search tips on `bayaan music search`, and clarify `--name` slugification in `bayaan analyze` and `bayaan start`.

## 0.5.0

### Minor Changes

- 41fc9f0: Use `bayaan timeline retime` to preview or apply a scene duration change. Later scenes, act boundaries, beats, and linked music, effects and dialogue follow the edit. The command preserves reference ranges and checks the rebuilt audio before replacing project files.
- 5da3b77: Add `bayaan timeline roll` to move a shared scene cut and rebuild linked audio without changing the total duration, later cuts or beats. `bayaan check` can now suggest a dry run when an isolated mismatch maps to an editable boundary.
- bae133e: Profile local tracks and build timeline-linked music, procedural effects and a dialogue-aware mix with `audio profile` and `audio build`. Track music credits, audit reference audio and missing or stale licenses, and optionally look up Openverse metadata with `music search`.

### Patch Changes

- eba5ddf: Update the npm README with separate reference and blank project quickstarts, supported agent targets, and a worked timeline repair.
- fe55c43: Fix `check` and `diff` missing hard cuts between still images. A sustained hold now separates the local motion baselines, so a distant cut cannot hide the timing offset of another cut.
- 5d9cc2e: Verify true peak and loudness after AAC encoding when mastering with remux-audio. Retry from the source and leave the destination untouched if the peak cannot be verified.

## 0.4.0

### Minor Changes

- ca87438: Add `bayaan remux-audio` (lossless video copy with Remotion WAV or `--audio` replacement plus `loudnorm` + `alimiter level=disabled`) and `bayaan patch` (frame-accurate start/interior/tail splicing with `--keep-audio` or re-rendered audio) (#15).
- 8ae331a: Add `ebur128=peak=true` loudness (`I` LUFS, `LRA` LU, true peak dBFS) and clipping/dynamic-range warnings to `bayaan inspect`, with `--no-audio-qc`, `--target-lufs`, and `--max-true-peak` flags (#16).
- 6e8e6e0: Add pure-JS bitmap timestamp label fallback for `bayaan zoom` and `bayaan inspect` contact sheets when ffmpeg lacks `drawtext`, and report `drawtext` (with `ffmpeg-full` macOS hint) in `bayaan doctor` (#17).
- de9573b: Add `bayaan compare [refs...]` to aggregate cuts, avg shot duration, BPM, silences, and palette across analyzed references, plus `bayaan new --blank` (with `--fps`, `--width`, `--height`, `--duration`) and `--no-ref-audio` (#18).
- 466f602: Add `bayaan audit [dir]` for pre-render checks (missing assets, EOF overflows, truncated audio, duplicate clip reuse, overlapping unmuted source audio windows, and `@remotion/*` version drift), and report Remotion version mismatches in `bayaan doctor` (#19).
- dc9a8e1: Add `--fast-seek` and `--step <seconds>` to `bayaan inspect` for fast input-side keyframe-seek contact sheets on multi-hour raw footage, with automatic temp-file cleanup and bitmap timestamp labels (#20).
- 3a7c5c1: Add optional `bayaan tracks <files...>` (multi-track OBS profiler labeling `silent`, `duplicate`, and `distinct` streams) and `bayaan sync --master <ref> <targets...> [--transcripts <dir>]` (pure-JS FFT envelope cross-correlation, multi-window drift check, and transcript phrase-anchor false-peak rescue) (#22).
- fcaf181: Add pluggable `bayaan transcribe` (`--from` `.srt`/`.vtt`/`.json` importer, local `whisper.cpp`, thin REST adapters for Sarvam/Deepgram/Groq/OpenAI, and safe `BAYAAN_STT_CUSTOM_CMD` escape hatch), `.env.example` scaffolding in `bayaan init`, and redacted STT readiness status in `bayaan doctor` (#23).

### Patch Changes

- 74d62c2: Add typography container-fidelity and creator/YouTube naked-text guardrails to `bayaan-brand-remap` and `style-spec-template.md` (#21).

## 0.3.0

### Minor Changes

- f445163: Add `bayaan inspect <video>` (contact sheet, timestamp grid, `activeRange` / `deadRanges` frozen-clip lint, thin baked pillarbox & edge-seam detector, and cut-to-audio sync), audio `dynamics` (`peak`, `swells`, `silences`) in `beats.json`, auto-crop letterbox/pillarbox detection in `analyze`, 1-based `grid` row/col coordinates in `zoom` `meta.json`, `--srt <file>` subtitle/vocal-pause scaffolding (`src/lyrics.ts`) in `new` and `start`, `.agents/skills` (`agents`) support in `init`, and parent/sibling lookup fallback for basename-only reference sources.

## 0.2.0

### Minor Changes

- 61adf79: Add `bayaan start <video> [dir]` for one-command onboarding (`analyze` + `new` + `init`, plus optional `--install`), reject HTTP(S) URLs with an actionable local-file error, parallelize independent `analyze` ffmpeg passes, add fast-cut / zero-cut / content-only diagnostic tips in `analyze` and `check`, and improve README onboarding ergonomics.

## 0.1.1

### Patch Changes

- 469ac86: Harden filesystem and process handling: refuse writes/deletes through symlinks, preserve user files on `new --force`, bound subprocesses, keep report paths inside code spans, store the absolute reference path in an ignored sidecar, and publish with npm Trusted Publishing.

## 0.1.0

### Minor Changes

- daa4b6b: Initial release (0.1.0): `doctor`, `init`, `analyze`, `zoom`, `new`, `render-range`, `diff` and `check` commands with `--json` output, bundled ffmpeg/ffprobe fallback, a Remotion project template, and agent skills installed by `bayaan init` for Claude Code, GitHub Copilot, Cursor and OpenCode.

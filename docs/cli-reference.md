# CLI reference

Every `bayaan` command, its options, what it writes and how it exits. This page mirrors
`bayaan <command> --help`; the CLI contract snapshot (`packages/cli/test/__contract__/cli-contract.json`) is the
machine-checked source of truth.

Install Bayaan with `npm install -g bayaan` (see [installation guide](installation.md)).

```text
bayaan [--json] [--verbose] <command> [options]
```

## Global options

| Option | Meaning |
|---|---|
| `--json` | Print one machine-readable JSON object on stdout instead of human output. Accepted before or after the command name. |
| `--verbose` | Log the underlying ffmpeg/ffprobe/remotion commands to stderr. |
| `-V`, `--version` | Print the version. |
| `-h`, `--help` | Help for the program or a command (`bayaan diff --help`). |

## Workspace

Commands read and write `.bayaan/` in the current directory (or in `--project <dir>` / `--dir <project>` where a
command has it). Run `analyze` and `zoom` where you keep the reference; run `render-range`, `diff` and `check` from
the Remotion project root that `bayaan new` created (it gets its own copy of the reference in its `.bayaan/`).

| Path | Written by |
|---|---|
| `.bayaan/reference/<name>/` | `analyze` (read by `new`, `diff`, `check`) |
| `.bayaan/zoom/<from>-<to>@<fps>/` | `zoom` |
| `.bayaan/renders/<from>-<to>@<fps>/` | `render-range` (also used internally by `diff` and `check`) |
| `.bayaan/diffs/<from>-<to>@<fps>/` | `diff` |
| `.bayaan/diffs/check/` | `check` |
| `.bayaan/audio.json` | your audio recipe, read by `audio build` |
| `.bayaan/edit.json` | your edit graph (clips, transitions, alpha overlays, audio), read by `composite`, `export otio`, and `export mlt` |
| `.bayaan/audio-licenses.json`, `.bayaan/CREDITS.md` | `audio build` (license manifest and generated credits) |
| `.bayaan/style-spec.md`, `.bayaan/brief.md` | your agent (skills), not the CLI |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success (for `diff` / `check`: drift at or under the threshold) |
| `1` | Usage error: bad option or range, missing file or reference, non-empty target directory, a failed ffmpeg/Remotion run |
| `2` | Missing dependency: no usable ffmpeg/ffprobe, a `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE` path that does not exist or run, or Remotion not installed in the project |
| `3` | Drift above `--threshold` (`diff` and `check` only) |

With `--json`, a failing command prints `{ "ok": false, "error": "<message>", "exitCode": <code> }` instead of
its result. Without `--json`, errors go to stderr as `bayaan: <message>`.

## Environment variables

| Variable | Effect |
|---|---|
| `BAYAAN_FFMPEG` | Path to the ffmpeg binary to use. Must exist and run, otherwise exit 2. |
| `BAYAAN_FFPROBE` | Path to the ffprobe binary to use. Same rules. |
| `BAYAAN_MELT` | Optional path to the Tier 1 MLT (`melt`) executable used by `bayaan composite --engine melt`. |
| `BAYAAN_BLENDER` | Optional path to the Tier 3 Blender 4.2+/5.x executable used by `bayaan vfx render` (also checks `PATH`, macOS `Blender.app`, and Windows `Program Files\Blender Foundation`). |
| `BAYAAN_BLENDER_TIMEOUT_MS` | Optional default Blender render timeout in milliseconds (`10000..86400000`; default `3600000` / 1 hour, overridden by `--timeout`). |
| `BAYAAN_RVM_MODEL` | Optional path to an Apache-2.0 Robust Video Matting `.onnx` file used by `bayaan cutout --backend rvm` (or `auto`). |
| `BAYAAN_PYTHON` | Optional path to the Python 3 executable (with `onnxruntime` + `numpy`) used by `bayaan cutout --backend rvm`. |
| `BAYAAN_MATTE_CMD` | Optional custom matting command template (`{input}`, `{output}`, `{width}`, `{height}`, `{fps}`) executed without a shell by `bayaan cutout --backend custom` (or `auto`). |
| `BAYAAN_BROWSER_EXECUTABLE` | Optional path to a local Chromium/Chrome headless binary for `bayaan render-overlay` (overridden by `--browser-executable`; checked by `bayaan doctor`). |

Without them, Bayaan uses a system ffmpeg/ffprobe on `PATH` that has the required filters, then the bundled
binaries.

---

## `bayaan doctor`

Check Node, ffmpeg/ffprobe, Remotion, STT, optional NLE engines, Tier 2 subject matting, and headless browser availability.

```text
bayaan doctor
```

No options. Reports the Node version (requires 20+), the ffmpeg and ffprobe in use with their path, version and
source (`env`, `system` or `bundled`), the required filters (`select`, `tile`, `scale`) and optional ones (`scdet`,
`drawtext`, `lut3d`, `vignette`, `noise`, `eq`, `blend`, `xfade`, `colorkey`, `lumakey`, `alphamerge`,
`alphaextract`, `despill`, `scale2ref`), optional Tier 1/3 external engines (`melt`, `kdenlive`, `blender`), optional Tier 2
subject matting readiness (`BAYAAN_MATTE_CMD`, `BAYAAN_RVM_MODEL`, `python3` + `onnxruntime`/`numpy`), optional
headless Chromium/Chrome detection (`BAYAAN_BROWSER_EXECUTABLE` or system install, plus a Linux `ldd` shared-library
check that surfaces missing libs before Remotion renders), and whether Remotion is installed in the current directory
(only needed later, for `new` projects and `render-range`).

- Writes: nothing.
- `--json`: `{ ok, node, ffmpeg, ffprobe, filters, remotion, stt?, engines?, matting?, browser? }`.
- Exit: `0` when Node, ffmpeg and ffprobe are usable; `2` otherwise (the message says how to fix it).

```bash
bayaan doctor
bayaan doctor --json
```

## `bayaan init`

Install the bayaan agent skills into this project and add `.gitignore` entries.

```text
bayaan init [--agents <list>] [--dir <project>] [--yes]
```

| Option | Default | Meaning |
|---|---|---|
| `--agents <list>` | detected, else prompt, else all | Comma-separated: `claude`, `copilot`, `cursor`, `opencode`, `agents`, `cursor-rules`, `all` |
| `--dir <project>` | current directory | Project directory |
| `--yes` | | Never prompt: use the detected agents, else all |

Agent selection: `--agents`, else agents detected from project markers, else an interactive prompt (TTY only,
never with `--yes` or `--json`), else all default skill agents. `cursor-rules` is opt-in only.

- Writes the `bayaan-*` skills to `.claude/skills/`, `.github/skills/`, `.cursor/skills/`, `.opencode/skills/`,
  `.agents/skills/` (`agents` — Antigravity, Codex, universal), or `.cursor/rules/<name>.mdc` (with references
  under `.cursor/rules/<name>/references/`) for `cursor-rules`.
- Appends the scaffold's ignore entries to `.gitignore` once (frames, zoom, diffs, renders, contact sheets,
  `public/audio/reference.*`) plus a reminder to ignore your reference videos.
- Re-running updates `bayaan-*` skills in place; it never touches other files and never deletes anything. Each
  file is reported as created, updated or unchanged.
- `--json`: `{ ok, directory, selection, detected, agents, skills, files, gitignore, summary, nextSteps }`.
- Exit: `0`; `1` for an unknown agent name.

```bash
bayaan init
bayaan init --agents claude,copilot --yes
bayaan init --agents cursor-rules --dir ../my-video
```

## `bayaan analyze`

Analyze a reference video into `.bayaan/reference/<name>/` (frames, scenes, beats, palette).

```text
bayaan analyze <video> [--fps <fps>] [--name <name>] [--scene-threshold <score>] [--with-transcript]
```

| Option | Default | Meaning |
|---|---|---|
| `<video>` | | Path to the reference video |
| `--fps <fps>` | `4` | Frames per second to extract |
| `--name <name>` | slug of the file name | Reference name |
| `--scene-threshold <score>` | `0.3` | Scene-change score (0-1) above which a cut is detected |
| `--with-transcript` | | Transcribe audio into `.bayaan/reference/<name>/transcript.json` when STT is configured |

Writes `.bayaan/reference/<name>/`:

| File | Contents |
|---|---|
| `meta.json` | ffprobe metadata: duration, fps, resolution, audio streams, optional active `crop` box (when letterboxed/pillarboxed), and `source` (the video filename; `.source` holds the local path) |
| `frames/<fps>/tSSSSSS.mmm.jpg` | Frames named by timestamp (`t000012.250.jpg` = 12.25 s). Re-running replaces all frames. |
| `scenes.json` | `cuts[]` (`time`, `score`) and `scenes[]` (`index`, `start`, `end`, `duration`, `cutScore`) |
| `beats.json` | `bpm` estimate, `beats[]` (`time`, `strength`), and `dynamics` (`peak`, energy `swells[]`, `silences[]`) from an audio energy envelope |
| `palette.json` | Overall and per-scene dominant colors |
| `contact-sheet.jpg` | One-image overview of the whole reference |

- `--json`: `{ ok, name, video, directory, meta, crop, files, counts, analysisFps, sceneThreshold, bpm }`.
- Exit: `0`; `1` for a bad option or unreadable video; `2` without ffmpeg/ffprobe.

```bash
bayaan analyze ref.mp4
bayaan analyze ~/refs/launch.mp4 --name launch --fps 8
bayaan analyze ~/refs/launch.mp4 --name launch-weak --fps 1 --scene-threshold 0.2
```

## `bayaan tracks`

Profile every audio stream across multi-track media files and label each as `silent`, `duplicate`, or `distinct`.

```text
bayaan tracks <files...>
```

- Reports `meanDb`, `maxDb`, `p50Db`, `p90Db`, `activeRatio`, pairwise correlations, and `duplicateOf`.
- `--json`: `{ ok, tracks, correlations }`.

## `bayaan sync`

Align one or more multi-POV / multi-cam media files onto `--master` using pure-JS FFT envelope cross-correlation,
multi-window drift checks, and optional transcript phrase-anchor refinement.

```text
bayaan sync --master <file> [--transcripts <dir>] [--out <file>] <targets...>
```

- Sign convention: `master_time = local_time + offsetSeconds`.
- Writes `.bayaan/sync/offsets.json` by default (`--out` to override).
- `--json`: `{ ok, convention, master, outFile, offsets }`.

## `bayaan transcribe`

Transcribe an audio/video file (or import `.srt`, `.vtt`, or `.json`) into canonical `.bayaan/transcripts/<name>.json`
and readable `.md`.

```text
bayaan transcribe [input] [--provider <name>] [--from <file>] [--merge <offsets>] [--name <name>] [--normalize]
                  [--word-timestamps] [--keyterms <list>] [--out <path>]
```

- Providers: `auto` (default: local `whisper-cli` + model → first configured `.env` key → `BAYAAN_STT_CUSTOM_CMD`),
  `local`, `sarvam`, `deepgram`, `groq`, `openai`, `custom`, `off`.
- `--word-timestamps` requests word-level `{ word, start, end }[]` timings across providers (`whisper-cli -ojf`,
  OpenAI/Groq `timestamp_granularities[]=word`, Deepgram `utterances[].words[]`, and Sarvam word timestamps).
- `--merge <offsets>` reads an `offsets.json` from `bayaan sync` plus `.bayaan/transcripts/*.json` and writes a single
  chronological `merged-timeline.json` + `.md` (preserving shifted `words[]` when present).
- Exits `0` cleanly with a setup hint when no STT provider is configured.
- `--json`: `{ ok, skipped, provider, source, json, markdown, segments, words?, message? }`.

## `bayaan zoom`

Re-extract one time range at high fps with a motion contact sheet and frame-difference strip.

```text
bayaan zoom <video> --from <seconds> --to <seconds> [--fps <fps>] [--out <dir>]
```

| Option | Default | Meaning |
|---|---|---|
| `<video>` | | Reference video file (`source` in `meta.json`) |
| `--from <seconds>` | | Range start |
| `--to <seconds>` | | Range end |
| `--fps <fps>` | `30` | Extraction frame rate (1-120) |
| `--out <dir>` | `.bayaan/zoom/<from>-<to>@<fps>` | Output directory, which must stay inside the current project |

Writes to the output directory:

| File | Contents |
|---|---|
| `frames/SSSSS.mmm.jpg` | Timestamp-named frames (`00012.033.jpg` = 12.033 s) |
| `motion-sheet.jpg` | Contact sheet of the range, labelled with timestamps (native `drawtext`, or pure-JS bitmap badge fallback) |
| `diff-strip.jpg` | Frame-difference strip: bright = motion between consecutive frames |
| `meta.json` | Range, fps, tile `grid` (`cols`, `rows`, `thumbWidth`), frame list (with 1-based `row`, `col`), and per-frame motion `energy` |

- A range past the end of the video is an error; a range that extracts many frames prints a warning on stderr.
  Keep ranges short (0.5 to 3 s).
- `--json`: `{ ok, video, outDir, range, fps, frameCount, expectedFrameCount, labels, labelMethod, grid, files, peak, warnings }`.
- Exit: `0`; `1` for an invalid range; `2` without ffmpeg/ffprobe.

```bash
bayaan zoom ref.mp4 --from 6.5 --to 7.5
bayaan zoom ref.mp4 --from 23 --to 23.8 --fps 60
```

## `bayaan inspect`

Render a visual contact sheet + timestamp grid for any local clip or render (e.g. candidate footage or Phase 9 renders).

```text
bayaan inspect <video> [--fps <fps>] [--step <seconds>] [--tiles <n>] [--columns <n>] [--from <seconds>] [--to <seconds>]
               [--out <file>] [--fast-seek] [--no-audio-qc] [--target-lufs <lufs>] [--max-true-peak <dbfs>]
```

| Option | Default | Meaning |
|---|---|---|
| `<video>` | | Path to the local video file (URLs are rejected) |
| `--fps <fps>` | | Target sampling rate (overrides default `--tiles` when `--tiles` is omitted) |
| `--step <seconds>` | | Sample one tile every N seconds using fast input-side keyframe seeking |
| `--tiles <n>` | `36` | Number of tiles evenly spaced across the range (max `100`) |
| `--columns <n>` | `6` | Columns in the contact sheet grid |
| `--from <seconds>` | `0` | Range start |
| `--to <seconds>` | video duration | Range end |
| `--out <file>` | `.bayaan/inspect/<name>.jpg` | Output JPG path inside the project (writes `<name>.meta.json` alongside it) |
| `--fast-seek` | | Use fast input-side keyframe seeks for multi-hour footage (skips full-decode QA) |
| `--no-audio-qc` | | Skip `ebur128` loudness, beat and cut-to-audio analysis |
| `--target-lufs <lufs>` | `-14` | Target integrated loudness (LUFS) for warnings (`target ± 3 LUFS`) |
| `--max-true-peak <dbfs>` | `-1.0` | Maximum true peak (dBFS) before warning |

- `--json`: `{ ok, video, sheet, metaFile, meta, crop, motion, edgeSeams, audio, editorial?, warnings, range, grid, tiles }`.
  `editorial` (present in full-decode mode) reports `{ leadingSilentSeconds, trailingSilentSeconds, leadingDeadMotionSeconds, trailingDeadMotionSeconds, warnings }` to flag weak silent hooks and trailing dead holds.
- Exit: `0`; `1` for a URL, invalid range/options, or unreadable video; `2` without ffmpeg/ffprobe.

```bash
bayaan inspect out/final.mp4 --fps 1
bayaan inspect b-roll.mp4 --tiles 24 --columns 6
```

## `bayaan compare`

Aggregate pacing, cuts, BPM, silences and palette across analyzed references.

```text
bayaan compare [refs...]
```

| Argument | Default | Meaning |
|---|---|---|
| `[refs...]` | all under `.bayaan/reference/` | Reference names to compare |

- Outputs a Markdown table comparing cuts (`0–3 / 0–15 / 0–30 / 0–60s`), average shot duration (`all / 60s`), BPM, silence count, optional speech pacing (`15s/30s` hook WPS and first speech timestamp when `transcript.json` exists), and top palette hexes.
- `--json`: `{ ok, count, references, markdown }`.
- Exit: `0`; `1` when no references are found or a named reference is missing.

## `bayaan new`

Scaffold a Remotion project from an analyzed reference or as a blank project.

```text
bayaan new [dir] (--from-ref <name> | --blank) [--fps <fps>] [--width <px>] [--height <px>] [--duration <seconds>]
           [--no-ref-audio] [--srt <file>] [--force]
```

| Option | Default | Meaning |
|---|---|---|
| `[dir]` | current directory | Project directory |
| `--from-ref <name>` | | Reference analyzed with `bayaan analyze` (`.bayaan/reference/<name>`) |
| `--blank` | | Scaffold a clean blank Remotion project without copying reference media or multiple scene stubs |
| `--fps <fps>` | `60` | Frame rate for `--blank` projects |
| `--width <px>` | `1920` | Width in pixels for `--blank` projects |
| `--height <px>` | `1080` | Height in pixels for `--blank` projects |
| `--duration <seconds>` | `60` | Duration in seconds for `--blank` projects |
| `--no-ref-audio` | | Skip extracting/copying `public/audio/reference.*` from the reference video |
| `--srt <file>` | | Optional `.srt` / `.vtt` subtitle file to generate `src/lyrics.ts` with frame-synced `lyrics` and `vocalPauses` |
| `--force` | | Scaffold into a non-empty directory; existing generated files are backed up under `.bayaan/backups/<timestamp>/` and an existing `.gitignore` is merged, not replaced |

The reference is read from `<dir>/.bayaan/reference/<name>/` if present; otherwise it is copied there from
`./.bayaan/reference/<name>/` so the project is self-contained.

Writes into `<dir>`:

| File | Contents |
|---|---|
| `package.json`, `tsconfig.json`, `remotion.config.ts`, `.gitignore`, `README.md` | Remotion project with pinned versions |
| `src/index.ts`, `src/Root.tsx`, `src/Main.tsx` | Composition registered at the reference's fps, size and duration |
| `src/timeline.ts` | Single source of timing truth: per-scene `from`, `durationInFrames` and reference `refRange` (seconds), plus `beats` in frames |
| `src/theme.ts` | Palette from `palette.json` |
| `src/scenes/SceneNN.tsx` | One stub per detected scene, naming its reference range and frames |
| `public/audio/reference.*` | The reference audio track, wired as a timing guide (git-ignored) |

- Refuses a non-empty `dir` (ignoring `.bayaan/` and `.git/`) unless `--force`. With `--force`, differing files are backed up before they are overwritten and an existing `.gitignore` is merged. Never runs `npm install`.
- Prints the Remotion license notice (see [licensing](licensing.md)).
- `--json`: `{ ok, directory, reference, composition, counts, audio, files, warnings, nextSteps, license }`.
- Exit: `0`; `1` for a missing reference or non-empty directory; `2` without ffmpeg/ffprobe.

```bash
bayaan new video --from-ref ref
cd video && npm install
```

## `bayaan start`

Analyze a local reference video, scaffold a Remotion project and install agent skills in one step.

```text
bayaan start <video> [dir] [--name <name>] [--fps <fps>] [--scene-threshold <score>] [--srt <file>] [--agents <list>] [--yes] [--force] [--install]
```

| Option | Default | Meaning |
|---|---|---|
| `<video>` | | Path to the local reference video (URLs are rejected) |
| `[dir]` | `./<reference-name>` | Project directory |
| `--name <name>` | slug of the file name | Reference name |
| `--fps <fps>` | `4` | Frames per second to extract |
| `--scene-threshold <score>` | `0.3` | Scene-change score (0-1) above which a cut is detected |
| `--srt <file>` | | Optional `.srt` / `.vtt` subtitle file to generate `src/lyrics.ts` |
| `--agents <list>` | detected, else prompt, else all | Agents to configure via `init` |
| `--yes` | | Never prompt during `init` |
| `--force` | | Scaffold into a non-empty directory (backing up differing generated files) |
| `--install` | | Run `npm install` inside the new project directory |

- Prints a ready-to-copy agent prompt for the created project.
- `--json`: `{ ok, directory, reference, project, init, installed, prompt, nextSteps, warnings, license }`.
- Exit: `0`; `1` for a URL, missing video, non-empty target directory without `--force`, or failed `npm install`; `2` without ffmpeg/ffprobe.

```bash
bayaan start ~/refs/launch.mp4 video --install --yes
```

## `bayaan timeline roll`

Move **one shared cut** while keeping later cuts and total length fixed. If `check` finds a cut
at 3.40 s instead of 3.00 s and the next cut is already correct, at 30 fps use:

```bash
bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json
bayaan timeline roll --from-frame 102 --to-frame 90 --json
```

Both flags are absolute, zero-based frames: the current and desired first frame of the incoming
scene. Round each timestamp times **project FPS**, not `check --fps`. The scenes `[0,102)` and
`[102,180)` become `[0,90)` and `[90,180)`. The outgoing scene loses 12 frames and the incoming
scene gains 12. To shift everything after the cut instead, use `timeline retime`.

- Review `scene`, `nextScene`, `fromFrame`, `toFrame`, `delta` (signed cut movement), `changes`,
  `files`, `audio` and `warnings` before applying. `oldDuration` and `newDuration` stay equal.
  A stale source frame, a gap at the cut, overlapping scenes or a collapsed scene or act fails.
  A target equal to the current frame does nothing. Replaying the old command after moving the
  boundary fails because the original cut no longer exists.
- Act edges exactly at the cut follow it. Beats, reference ranges, time-zero dialogue and all
  other edges stay fixed. Review scene-local animation and captions, then re-render and recheck.
- The same `--project`, `--config`, literal timeline and staged audio rules as `timeline retime`
  apply. Linked music and effects rebuild against the moved boundary. If a previous ripple left
  `ducking.sourceDurations` on a changed range, the roll stops to avoid moving a voice splice.
  Replace the voice stems with recordings aligned to the current timeline before clearing that mapping.

## `bayaan timeline retime`

Resize one scene at its end and move later material by the same number of frames. Run from the
Remotion project root or add `--project <dir>`. Give **one absolute duration**, either `--frames`
(positive integer) or `--seconds` (rounded once at the project's FPS). This is not a speed change.

```bash
bayaan timeline retime --scene scene01 --frames 105 --dry-run --json
bayaan timeline retime --scene scene01 --frames 105 --json
```

In a 30 fps edit, resizing a 90-frame opening to 105 frames moves the next cut from 3.0 to 3.5 s.
A 300-frame composition becomes 315 frames. Repeating the command is a no-op.

- `--dry-run` plans the edit and renders any linked audio in temporary storage. Check `delta`,
  `oldDuration`, `newDuration` (composition frames), `changes` (old/new starts and lengths by ID),
  `movedBeats`, `removedBeats`, `files`, `warnings` and `audio` (build result or `null`).
  Omit `--dry-run` to apply. The command re-reads the current project each time.
- Use the literal `src/timeline.ts` exports generated by `bayaan new`. Scenes must be ordered and
  non-overlapping. Gaps and trailing padding are preserved. Act edges and beats at or after the
  old cut move with it. Trimming removes beats in the deleted tail and clamps act edges there to
  the new cut; an empty act is rejected. Composition length changes by the same delta.
  IDs, comments, `refRange`, reference metadata and reference-time marks are not rewritten.
- With `.bayaan/audio.json`, the command rebuilds the score, effects, dialogue mix and credits
  before publishing. Use `--config <file>` for a different project-relative recipe. Existing
  generated WAVs without a recipe block the edit. With neither, only the timeline changes.
- Full-length `ducking.under` recordings stay untouched. `ducking.sourceDurations` in the recipe
  records the original frame counts of resized scenes. A longer scene inserts silence at its tail;
  a shorter one skips the trimmed audio. Listen across cuts, especially mid-sentence. Keep the
  recipe with `src/timeline.ts` so `audio build` can reproduce the mix. Remove `sourceDurations`
  only when all voice stems have been replaced with recordings aligned to the new timeline.
- This does **not** rewrite captions, arbitrary JSX offsets, scene animations, independent audio
  tracks or the reference timing guide. Review them and re-render the video. `check` compares
  against the original clock, so intentional edits can report drift.

Commit a checkpoint before trimming: extending a scene again cannot restore deleted beat markers.
Invalid timing, an unavailable source or a failed audio build leaves previous outputs untouched.
Apply and `audio build` share the `.bayaan-edit/` staging directory. If interrupted, first confirm
no writer is running and check `.bayaan-edit/previous/` for original files before removing the directory.

## `bayaan audio profile`

```bash
bayaan audio profile work/music/theme.wav --window 10 --json
```

Measures the first local audio stream offline. `--window` accepts 0.1–60 seconds (default 10).
`--json` returns `durationSeconds`, estimated `bpm` (or `null`), `rmsDb`, `peakDb`, a `curve` of
`{ from, to, rmsDb, peakDb }` windows and candidate `sections` with `{ start, end, label, avgDb }`
(times in seconds, duration-weighted RMS level).
Levels are dBFS with a −96 dB floor. These are sample peaks, not mastered true peaks.
An `intro`, `buildup`, `drop`, `breakdown` or `climax` is an energy-based suggestion; listen before choosing cuts.

## `bayaan beats`

Detect beat onsets, estimated BPM, and audio dynamics from any local audio (`.wav`, `.mp3`, `.m4a`, `.flac`, `.aac`,
`.ogg`) or video (`.mp4`, `.mov`, `.mkv`, `.webm`) file without needing to run full `bayaan analyze`.

```text
bayaan beats <media> [--out <file>] [--project <dir>]
```

| Option | Default | Meaning |
|---|---|---|
| `<media>` | | Local audio or video file (URLs are rejected) |
| `--out <file>` | | Optional JSON output path inside `--project` (e.g. `.bayaan/beats.json`) directly consumable by `bayaan composite --snap-beats` and `bayaan audio build --snap-beats` |
| `--project <dir>` | current directory | Project directory for resolving `--out` and relative media paths |

- `--json`: `{ ok, media, out?, method, audioStream, windowSeconds, bpm, beatCount, beats, dynamics? }`.
- Exit: `0`; `1` for a URL, missing audio stream, or invalid path; `2` without ffmpeg/ffprobe.

```bash
bayaan beats work/music/theme.wav --out .bayaan/beats.json --json
```

## `bayaan audio build`

```text
bayaan audio build [--project <dir>] [--config <file>] [--edit <file>] [--snap-beats <file>] [--snap-tolerance <seconds>]
```

| Option | Default | Meaning |
|---|---|---|
| `--project <dir>` | `.` | Project directory |
| `--config <file>` | `.bayaan/audio.json` | Project-relative JSON audio recipe |
| `--edit <file>` | | Build score, SFX, and dialogue against an `edit.json` clip graph instead of Remotion `src/timeline.ts` (also auto-detected from `.bayaan/edit.json` when `src/timeline.ts` is absent) |
| `--snap-beats <file>` | | Optional `beats.json` path (requires `--edit` or `.bayaan/edit.json`) to snap clip cuts — including dissolves — to strong beats identically to `bayaan composite --snap-beats` |
| `--snap-tolerance <seconds>` | `0.45` | Maximum seconds to shift a cut when `--snap-beats` is set |

Use project-relative paths with forward slashes, without
links or `..`. For a single scene, start with
`{"music":{"src":"work/music/theme.wav","sections":[{"act":"scene01"}]}}`.
For a longer edit with dialogue, adapt this recipe to your own media, verified credits and scene IDs:

```json
{
  "music": {
    "src": "work/music/theme.wav",
    "license": {
      "title": "Example track", "artist": "Example artist",
      "sourceUrl": "https://example.org/track", "license": "CC BY 4.0",
      "creditLine": "Example track by Example artist, CC BY 4.0 (edited)"
    },
    "sections": [
      { "act": "scene01", "srcStart": 4, "gain": 0.7, "fadeIn": 0.1 },
      { "act": "scene02", "srcStart": 41, "crossfade": 0.2, "lowpassHz": 3200, "fadeOut": 0.1 },
      { "act": "scene03", "mode": "silence" },
      { "act": "scene04", "srcStart": 80, "hardCutEnd": 0.25 }
    ]
  },
  "sfx": [
    { "type": "sub_hit", "at": "scene01.start" },
    { "type": "whoosh", "before": "scene02.start", "offsetS": -0.1, "pan": -0.2 },
    {
      "src": "public/audio/sfx/impact.wav",
      "at": "scene02.end",
      "durationS": 0.6,
      "fadeOutS": 0.08,
      "gain": 0.85,
      "pan": 0.25,
      "license": {
        "title": "Cinema Impact", "artist": "Example Foley",
        "sourceUrl": "https://freesound.org/s/12345", "license": "CC0 1.0",
        "creditLine": "Cinema Impact by Example Foley (CC0)"
      }
    },
    { "type": "riser", "during": "scene02" },
    { "type": "tick", "during": "scene04", "everyS": 1, "gain": 0.25 }
  ],
  "ducking": { "under": ["vo_*"], "amountDb": -6, "lowpassHz": 3200 },
  "master": { "targetLufs": -14, "truePeakDb": -1.2 }
}
```

- `src/timeline.ts` must export literal `FPS`, `DURATION_IN_FRAMES`, `scenes` and optionally `acts`.
  Each range has a unique `id`, `from` and `durationInFrames`. Project code is never executed.
  The in-memory builder supports compositions up to 10 minutes. `timeline retime` and `timeline roll` rebuild automatically;
  rebuild manually after other timeline changes.
- `music` is optional when building SFX-only or dialogue+SFX mixes. `act` selects a scene or act ID. Ranges cannot
  overlap. Gaps and `silence` mute music only. `gain` is linear. `srcStart`, `fadeIn`, `fadeOut`, `crossfade` and
  `hardCutEnd` are seconds; `hardCutEnd` mutes the end of the range. Put `crossfade` on the incoming section: the
  previous source must extend past the cut by that amount. Do not also fade either side of that cut.
- Optional `sfx` supports both procedural synth hits (`sub_hit`, `whoosh`, `riser`, `ui_pop`, `tick`) and real
  local audio sample cues (`src`, optional `srcStartS`, `durationS`, `fadeInS`, `fadeOutS`, `gain`, stereo `pan`
  in `[-1, 1]`, and `license`). Use `at` or `before` with `id.start` or `id.end` (`before` defaults to −0.1 seconds),
  or `during` with an ID to fill a range. `everyS` repeats hits within that range.
- Optional `ducking.under` lists voice stems aligned to time zero, including leading silence.
  Bare names resolve under `public/audio/`; a trailing `*` matches a filename prefix.
  Music dips by `amountDb` (default −6) while voice exceeds `thresholdDb` (default −40 dBFS).
  `lowpassHz` optionally softens music under speech. The mix **includes** these voices.
- Outputs are 48 kHz, 24-bit WAVs in `public/audio/`: `score_bed.wav` (ducked stereo music, or silence on SFX-only builds),
  `sfx_stem.wav` (mono when synth-only and unpanned, stereo when using sample cues or `pan`), `mix.wav` (stereo sum).
  Only the mix gets optional `master` loudness and peak processing. Replace the timing guide with
  `<Audio src={staticFile("audio/mix.wav")} />` or use the separate stems with your existing dialogue, never both.
  Use `remux-audio` with `--loudnorm` to verify the final AAC export; encoding can change peaks.
- `--json` reports `files`, `sampleRate`, `samples`, optional `sfxChannels` (`1` or `2`), `sections` with absolute sample bounds,
  optional `ducking` (active seconds and voice-to-music dB), optional `measured`, optional `snappedCuts` (when `--snap-beats` is set), and `warnings`.
- The builder hashes the source, bed, mix and any sample SFX files in `.bayaan/audio-licenses.json` and regenerates
  `.bayaan/CREDITS.md`. Missing license metadata produces a warning, not permission. `bayaan audit`
  warns on recognizable static imports with `reference-audio`, `audio-license-missing` or
  `audio-license-stale`. Dynamic paths may not be detected. Verify rights before publishing.

## `bayaan music search`

```bash
bayaan music search "cinematic piano" --limit 5 --json
```

Explicit online lookup only: sends the query to Openverse, without uploading media or downloading tracks.
`--limit` is 1–20 (default 10). `results` includes CC0 or CC BY metadata, attribution and source links.
Verify the original license, obtain the file separately and record the required credit. No API key is needed.

See [music licensing](licensing.md#music-licensing) for how to retain evidence and credit other tracks.

## `bayaan sfx search`

```bash
bayaan sfx search "whoosh" --limit 5 --json
```

Explicit online lookup for CC0 / CC BY sound effects and Foley via Openverse (`category=sound_effect`,
primarily Freesound). Same rules as `bayaan music search`: `--limit` is 1–20 (default 10), no files are
uploaded or downloaded, and no API key is required.

## `bayaan grade`

Apply a filmic color grade (optional 3D `.cube` LUT with intensity blend, contrast/saturation,
vignette, and subtle luma-only film grain) to a video using FFmpeg.

```text
bayaan grade <input> --out <file> [--lut <file>] [--intensity <strength>] [--contrast <value>]
             [--saturation <value>] [--vignette <amount>] [--grain <amount>] [--crf <value>]
```

| Option | Default | Meaning |
|---|---|---|
| `<input>` | | Input local video file |
| `--out <file>` | | Output graded MP4 path (must be a distinct path inside the project) |
| `--lut <file>` | | Optional 3D `.cube` LUT file (validated before encoding; max 64 MiB) |
| `--intensity <strength>` | `1` | Blend strength for `--lut` (`0` = bypass LUT, `1` = full LUT) |
| `--contrast <value>` | `1` | `eq` contrast multiplier (`0.5..2`) |
| `--saturation <value>` | `1` | `eq` saturation multiplier (`0..2`) |
| `--vignette <amount>` | `0` | Subtle radial vignette strength (`0..1`) |
| `--grain <amount>` | `0` | Subtle luma-only temporal film grain (`0..30`) |
| `--crf <value>` | `18` | H.264 output CRF quality (`0..51`, lower is higher quality) |

- Stream-copies MP4-compatible audio (`aac`, `mp3`, `ac3`, `eac3`, `alac`, `opus`) and transcodes incompatible
  audio (such as PCM WAV) to AAC automatically with a warning. Preserves BT.709 color tags (`colorspace`,
  `color_primaries`, `color_trc`, `color_range`) and pads odd dimensions cleanly to even sizes.
- `--json`: `{ ok, input, out, lut, intensity, grain, vignette, contrast, saturation, crf, duration, width, height, warnings }`.
- Exit: `0`; `1` for invalid options/LUT or encoding failure; `2` when ffmpeg/ffprobe or required grading filters are unavailable.

```bash
bayaan grade out/video.mp4 --out out/graded.mp4 --grain 3 --vignette 0.25 --contrast 1.04
bayaan grade out/video.mp4 --out out/graded.mp4 --lut looks/film.cube --intensity 0.75 --json
```

## `bayaan cutout`

Extract a universal full-range grayscale luma matte MP4 (`white` = foreground subject, `black` = transparent
background) using Tier 0 keying (`chroma` / `luma`) or Tier 2 neural subject matting (Apache-2.0 Robust Video
Matting ONNX via `BAYAAN_RVM_MODEL` or any external tool via `BAYAAN_MATTE_CMD`), and optionally export an
alpha-channel ProRes 4444 `.mov` or VP9 `.webm` foreground cutout (`--fg-out`).

```text
bayaan cutout <input> --out <file> [--backend <auto|chroma|luma|rvm|custom>] [--key-color <hex>]
              [--similarity <0-1>] [--blend <0-1>] [--luma-threshold <0-1>] [--luma-tolerance <0-1>]
              [--feather <0-20>] [--invert] [--fg-out <file>] [--despill <none|green|blue>]
              [--downsample <0.1-1>] [--crf <0-51>] [--from <seconds>] [--to <seconds>] [--project <dir>]
```

| Option | Default | Meaning |
|---|---|---|
| `<input>` | | Input local video file |
| `--out <file>` | | Output full-range grayscale matte `.mp4` / `.mov` path inside `--project` |
| `--backend <name>` | `auto` | `auto` (`--key-color` → `chroma`, else `BAYAAN_MATTE_CMD` → `custom`, else `BAYAAN_RVM_MODEL` → `rvm`), `chroma`, `luma`, `rvm`, or `custom` |
| `--key-color <hex>` | | Key color preset (`green`, `blue`) or 6-digit hex (`#00FF00`, `0x00FF00`) for `chroma` |
| `--similarity <value>` | `0.28` | Chroma similarity threshold (`(0, 1]`) |
| `--blend <value>` | `0.08` | Chroma/luma edge softness blend (`[0, 1]`) |
| `--luma-threshold <value>` | `0.1` | Luma key brightness threshold (`[0, 1]`) |
| `--luma-tolerance <value>` | `0.1` | Luma key tolerance (`(0, 1]`) |
| `--feather <px>` | `0` | Optional Gaussian edge blur radius in pixels (`[0, 20]`) |
| `--invert` | `false` | Invert matte polarity (`black` = foreground, `white` = background) |
| `--fg-out <file>` | | Optional alpha foreground `.mov` (ProRes 4444) or `.webm` (VP9) generated via `alphamerge` |
| `--despill <mode>` | `none` | Color spill suppression on `--fg-out`: `none`, `green`, or `blue` |
| `--downsample <ratio>` | auto by resolution | RVM ONNX `downsample_ratio` override (`[0.1, 1]`) |
| `--crf <value>` | `14` | H.264/VP9 output CRF quality (`0..51`) |
| `--from <seconds>` / `--to <seconds>` | full clip | Optional trim window in seconds |
| `--project <dir>` | current directory | Project directory |

- **Environment variables (Tier 2 neural matting):**
  - `BAYAAN_RVM_MODEL`: path to an Apache-2.0 Robust Video Matting `.onnx` file (`rvm_mobilenetv3_fp32.onnx` or `rvm_resnet50_fp32.onnx`), run via `python3` (or `BAYAAN_PYTHON`) with `onnxruntime` + `numpy` (no OpenCV required).
  - `BAYAAN_MATTE_CMD`: custom matting command template executed safely without a shell; must include `{input}` and `{output}` placeholders (also supports `{width}`, `{height}`, `{fps}`).
- **Multi-frame subject layout (`subjectBbox`):** samples 3 matte frames (25% / 50% / 75% of duration, or 1 frame for clips `< 0.3 s`) and computes a median foreground bounding box with `centerX`, `headTopY`, `suggestedTextY` (2D pixel Y), `suggestedBlenderYOffset`, `suggestedScale`, `suggestedTracking` (ready to pass into `bayaan vfx render --preset title-3d`), and `safeZone` (`top` | `left` | `right` | `bottom`).
- `--json`: `{ ok, backend, input, out, fgOut, width, height, fps, duration, range, subjectBbox?, warnings }`.
- Exit: `0`; `1` for invalid options/paths or processing failure; `2` when the requested matting backend or FFmpeg is unavailable.

```bash
bayaan cutout media/speaker.mp4 --out out/speaker-matte.mp4 --backend chroma --key-color green --fg-out out/speaker-fg.mov --despill green --json
BAYAAN_RVM_MODEL=~/models/rvm_mobilenetv3_fp32.onnx bayaan cutout media/speaker.mp4 --out out/speaker-matte.mp4 --json
```

## `bayaan render-overlay`

Render a Remotion composition (or subrange) with a genuine alpha channel (`ProRes 4444` `.mov` or `VP9` `.webm`)
so `bayaan composite` or an external NLE can layer motion graphics over native footage without re-encoding camera clips inside Chromium.

```text
bayaan render-overlay --out <file> [--codec <name>] [--composition <id>] [--from <seconds>] [--to <seconds>]
                      [--entry <file>] [--project <dir>] [--browser-executable <path>]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | | Output `.mov` (`prores`) or `.webm` (`vp9`) file path inside the project |
| `--codec <name>` | inferred from extension | `prores` (ProRes 4444 `yuva444p10le`) or `vp9` (`yuva420p`) |
| `--composition <id>` | only composition | Composition ID when the project registers several |
| `--from <seconds>` | `0` | Optional start time in seconds |
| `--to <seconds>` | composition end | Optional end time in seconds |
| `--entry <file>` | `src/index.ts` | Remotion entry point relative to `--project` |
| `--project <dir>` | current directory | Remotion project directory |
| `--browser-executable <path>` | `BAYAAN_BROWSER_EXECUTABLE` | Custom Chromium/Chrome headless binary path (also settable via `BAYAAN_BROWSER_EXECUTABLE`) |

- Verifies the rendered pixel format via `ffprobe` (including `libvpx-vp9` / `alpha_mode=1` for VP9 WebM) and warns if no alpha channel is detected.
- `--json`: `{ ok, project, composition, out, codec, pixelFormat, hasAlpha, width, height, fps, frames, browserExecutable?, warnings }`.
- Exit: `0`; `1` for invalid options/paths or Remotion failure; `2` when `@remotion/cli` or `ffprobe` is missing.

```bash
bayaan render-overlay --out out/hud.mov --codec prores --json
bayaan render-overlay --out out/captions.webm --codec vp9 --from 0 --to 12 --json
```

## `bayaan composite`

Composite `.bayaan/edit.json` (trimmed base clips, transitions, transparent Remotion/image overlays, and mastered or clip audio) into a finished BT.709 MP4/MOV using Tier 0 FFmpeg (default) or Tier 1 MLT (`melt`) with exact integer frame parity.

```text
bayaan composite --out <file> [--edit <file>] [--project <dir>] [--engine <name>] [--crf <value>]
                 [--snap-beats <file>] [--snap-tolerance <seconds>] [--loudnorm [targetLufs]]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | | Output `.mp4` or `.mov` path inside the project |
| `--edit <file>` | `.bayaan/edit.json` | Edit graph JSON file inside the project |
| `--project <dir>` | current directory | Project directory |
| `--engine <name>` | `auto` | Backend: `auto` (FFmpeg), `ffmpeg`, or `melt` (Tier 1 MLT) |
| `--crf <value>` | `18` | H.264 output CRF (`0..51`) |
| `--snap-beats <file>` | | Optional `beats.json` (from `bayaan beats` or `bayaan analyze`) to snap internal clip cuts — including dissolves — to strong beats |
| `--snap-tolerance <seconds>` | `0.45` | Maximum seconds to shift a cut when `--snap-beats` is set |
| `--loudnorm [targetLufs]` | disabled (`-14` when bare) | Normalize output audio loudness via EBU R128 `loudnorm` (`-30..-5` LUFS, `TP=-1.5`) — ideal for footage-first dialogue edits |

Example `.bayaan/edit.json`:

```json
{
  "version": 1,
  "name": "hook-cut",
  "fps": 30,
  "width": 1920,
  "height": 1080,
  "clips": [
    { "id": "hook", "src": "media/cam_a.mp4", "inS": 1.2, "sceneId": "scene01", "fit": "cover" },
    { "id": "broll", "src": "media/cam_b.mp4", "inS": 0, "durationS": 4.5, "speed": 0.5, "loop": true, "transitionIn": { "type": "dissolve", "durationS": 0.4 } }
  ],
  "overlays": [
    { "id": "hud", "src": "out/hud.mov", "kind": "video", "atS": 0, "durationS": 6.0, "opacity": 1 },
    { "id": "badge", "src": "media/logo.png", "kind": "image", "atS": 1.0, "durationS": 3.0, "x": 40, "y": 40, "opacity": 0.9 }
  ],
  "audio": { "src": "public/audio/mix.wav", "inS": 0, "volume": 1 }
}
```

- `clips[]`: project-relative `src`, `inS`, and one of `outS`, `durationS`, or `sceneId` (linked to `src/timeline.ts`). Optional `fit` (`cover` | `contain`), `speed` (`0.05..16`, with chained `atempo` audio — e.g. `0.25` stretches a 1 s 3D render to 4 s), `loop` (`true` loops shorter media to fill `durationS`), `volume` (`0..4`), `muted`, and `transitionIn` (`dissolve`, `fadeblack`, `wipeleft`, `wiperight`, `slideleft`, `slideright`).
- `overlays[]`: transparent video (`kind: "video"`, ProRes 4444 `.mov` or VP9 `.webm` decoded with `libvpx-vp9`) or still PNG/WebP (`kind: "image"`), positioned via `atS` or `sceneId`, optional `durationS`, `x`, `y`, `width`, `height`, `fit` (`cover` | `contain`, for aligning resized/cropped footage in sandwich composites), `opacity` (`(0, 1]`), video `speed` (`0.05..16`), video `loop` (`boolean`), and optional grayscale luma `matte` (`{ src, kind?: "video" | "image", inS?, invert? }`). Both `--engine ffmpeg` (`alphamerge`) and `--engine melt` (native MLT matte tractor binding) support `overlay.matte` with full parity, enabling text-behind-subject sandwich layers on either engine with exact integer frame parity.
- Smooth `xfade` transitions automatically fall back to duration-matched hard cuts with a warning on FFmpeg builds lacking `xfade`.
- `--json`: `{ ok, engine, edit, out, width, height, fps, duration, clips, overlays, hasAudio, snappedCuts?, loudnormTargetLufs?, warnings }`.
- Exit: `0`; `1` for invalid edit graph/media or render failure; `2` when required engine (`ffmpeg`/`melt`) is missing.

```bash
bayaan composite --out out/final.mp4 --snap-beats .bayaan/beats.json --loudnorm -14 --json
bayaan composite --edit .bayaan/edit.json --out out/final.mp4 --engine melt --crf 16 --json
```

## `bayaan export otio`

One-way export of `.bayaan/edit.json` to an OpenTimelineIO (`.otio`) JSON timeline for DaVinci Resolve (Free & Studio), Kdenlive, Premiere Pro, and Final Cut Pro.

```text
bayaan export otio --out <file> [--edit <file>] [--project <dir>] [--relative-paths] [--bake-mattes]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | | Output `.otio` path inside the project |
| `--edit <file>` | `.bayaan/edit.json` | Edit graph JSON file |
| `--project <dir>` | current directory | Project directory |
| `--relative-paths` | `false` | Emit project-relative media paths instead of `file://` absolute URIs |
| `--bake-mattes` | `false` | Pre-bake matted overlays into real ProRes 4444 alpha `.mov` clips under `<out>-mattes/` for turnkey NLE transparency |

- Without `--bake-mattes`, overlays using grayscale luma `matte` store matte metadata under `metadata.bayaan.matte` and emit a warning; pass `--bake-mattes` (or `bayaan cutout --fg-out <fg.mov>`) for automatic zero-setup NLE alpha transparency.
- `--json`: `{ ok, format, edit, out, clips, overlays, duration, fps, bakedMattes?, warnings? }`.
- Exit: `0`; `1` for invalid edit graph or output path.

```bash
bayaan export otio --out out/timeline.otio --bake-mattes --json
```

## `bayaan export mlt`

One-way export of `.bayaan/edit.json` to an MLT / Kdenlive XML project (`.mlt` or `.kdenlive`) renderable headless with `melt` or openable in Kdenlive.

```text
bayaan export mlt --out <file> [--edit <file>] [--project <dir>] [--relative-paths]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | | Output `.mlt` or `.kdenlive` path inside the project |
| `--edit <file>` | `.bayaan/edit.json` | Edit graph JSON file |
| `--project <dir>` | current directory | Project directory |
| `--relative-paths` | `false` | Emit project-relative media paths instead of absolute paths |

- Natively binds grayscale luma `overlay.matte` layers into MLT matte tractors (matching `bayaan composite --engine melt` with full alpha/matte parity and no opaque-matte caveat).
- `--json`: `{ ok, format, edit, out, clips, overlays, duration, fps, warnings? }`.
- Exit: `0`; `1` for invalid edit graph or output path.

```bash
bayaan export mlt --out out/project.kdenlive --json
```

## `bayaan vfx presets`

List built-in Tier 3 Blender 4.x/5.x headless VFX presets (`title-3d`, `device-stage`, `filmic-grade`) and
check whether Blender is available via `BAYAAN_BLENDER`, `PATH`, macOS `Blender.app`, or Windows `Program Files\Blender Foundation`.

```bash
bayaan vfx presets --json
```

- `--json`: `{ ok, blender: { found, path, version }, presets: [{ id, title, description, supportsTransparent, requiresInput, parameters }] }`.
- Exit: `0`.

## `bayaan vfx render`

Render a Tier 3 Blender 4.x/5.x headless hero shot, 32-bit float filmic compositor pass, existing `.blend`
scene, or project-local Blender Python script into a verified BT.709 `.mp4` or transparent alpha overlay
(`.mov` ProRes 4444 / `.webm` VP9) ready for `bayaan composite` or Remotion.

```text
bayaan vfx render --out <file> (--preset <title-3d|device-stage|filmic-grade> | --blend <file> | --script <file>)
                  [--transparent | --no-transparent] [--width <px>] [--height <px>] [--fps <fps>]
                  [--duration <seconds>] [--scene-id <id>] [--from-frame <n>] [--to-frame <n>]
                  [--engine <auto|eevee|cycles>] [--render-engine <cycles|eevee>] [--samples <count>]
                  [--device <auto|cpu|gpu>] [--look <agx|filmic|standard>] [--draft] [--cache]
                  [--text <label>] [--font <file>] [--material <metallic|matte|emissive|light>]
                  [--scale <0.2-3>] [--tracking <0.5-3>] [--y-offset <-2..2>]
                  [--framing <hero|macro|wide>] [--lighting <dark|studio|bright>]
                  [--accent <hex>] [--bg <hex>] [--texture <file>] [--input <file>]
                  [--exposure <-3..3>] [--bloom <0-1>] [--dispersion <0-0.05>] [--vignette <0-1>]
                  [--crf <0-51>] [--timeout <seconds>] [--project <dir>]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | | Output `.mp4`, `.mov`, or `.webm` path inside `--project` |
| `--preset <name>` | | Built-in Blender 4.x/5.x preset: `title-3d`, `device-stage`, or `filmic-grade` |
| `--blend <file>` | | Existing local `.blend` file to render headlessly (opened with Blender auto-execution disabled for safety; preserves scene `--samples`/`--device`/`--look` unless explicitly passed) |
| `--script <file>` | | Project-local Blender Python (`.py`) script; receives the JSON job config path after `--` (keys: `framesDir`, `width`, `height`, `fps`, `frameStart`, `frameEnd`, `transparent`, `engine`, `samples`, `device`, `look`) and must write numbered `.png` frames into `framesDir` |
| `--transparent` / `--no-transparent` | auto `true` for `title-3d` `.mov`, else `false` | Render alpha background (requires `.mov` ProRes 4444 or `.webm` VP9; not supported with `filmic-grade`). Automatically enabled for `--preset title-3d` with `.mov` output; pass `--no-transparent` for an opaque `.mov` |
| `--width` / `--height` | `1920` / `1080` (or `--input` size) | Even output dimensions in pixels (`64..7680` / `64..4320`) |
| `--fps` / `--duration` | `30` / `4` (or `--scene-id` / `--input`) | Frame rate (`1..120`) and duration in seconds (`>0..120`) |
| `--scene-id <id>` | | Inherit exact `fps` and `duration` from `src/timeline.ts` |
| `--from-frame` / `--to-frame` | `1` .. duration frames | Explicit inclusive Blender frame range (`1..1000000`; `--to-frame` cannot combine with `--duration`) |
| `--engine <name>` | `auto` | `auto` (`BLENDER_EEVEE` / `BLENDER_EEVEE_NEXT`, or `CYCLES` on headless Linux without display/DRI), `eevee`, or `cycles` |
| `--render-engine <name>` | | Explicit Blender render backend (`cycles` or `eevee`) |
| `--samples <count>` | `32` (`8` with `--draft`) / scene default (`--blend`) | Render sample count (`1..4096`) |
| `--device <name>` | `auto` (presets) / scene default (`--blend`) | Cycles compute device: `auto` (auto-detects `OPTIX`/`CUDA`/`HIP`/`METAL`/`ONEAPI` GPU, falling back to CPU), `cpu`, or `gpu` |
| `--look <name>` | `agx` (presets) / scene default (`--blend`) | View transform: `agx` (with automatic fallback to `Filmic`), `filmic`, or `standard` |
| `--draft` | `false` | Fast preview mode: adaptive sampling, capped Cycles light bounces, and `8` default samples |
| `--cache` | `false` | Reuse cached render output from `.bayaan/cache/vfx/` when inputs and options match (`cached: true` in `--json`) |
| `--text` / `--accent` / `--bg` | `"BAYAAN"` / `#38BDF8` / `#090D16` | Label and colors for `title-3d` and `device-stage` |
| `--font <file>` | Blender default | Custom `.ttf` / `.otf` / `.woff` font file for `title-3d` |
| `--material <preset>` | `metallic` | Surface preset for `title-3d`: `metallic`, `matte`, `emissive` (adds optical Fog Glow bloom with straight-alpha halo preservation), or `light` |
| `--scale` / `--tracking` / `--y-offset` | `1` / `1.05` / `0` | `title-3d` typography scale (`0.2..3`), letter tracking (`0.5..3`), and vertical world Z shift (`-2..2`, e.g. `subjectBbox.suggestedBlenderYOffset` from `bayaan cutout`) |
| `--framing` / `--lighting` | `hero` / `dark` | `device-stage` camera framing (`hero`, `macro`, `wide`) and studio lighting (`dark`, `studio`, `bright`) |
| `--texture <file>` | | Local PNG/JPG/MP4 placed onto the 3D display slab in `device-stage` (optional; falls back to `--accent` glow) |
| `--input <file>` | | Required input video for `filmic-grade` (audio is preserved & frame-synced on `.mp4`/`.mov`; omitted with a warning on `.webm`) |
| `--exposure` / `--bloom` / `--dispersion` / `--vignette` | `0` / `0.35` / `0.004` / `0.2` | 32-bit float compositor controls for `filmic-grade` (`--exposure` stops in `-3..3`) |
| `--crf <value>` | `18` | H.264/VP9 CRF quality (`0..51`) |
| `--timeout <seconds>` | `3600` (or `BAYAAN_BLENDER_TIMEOUT_MS`) | Blender render timeout (`10..86400` seconds) |
| `--project <dir>` | current directory | Project directory containing `--out`, `--script`, and `src/timeline.ts` |

- Renders numbered PNG frames headlessly in Blender background mode (with non-zero Python exit propagation) and encodes via Bayaan's FFmpeg for guaranteed BT.709 color tagging and alpha integrity.
- `--json`: `{ ok, mode, preset, blenderVersion, engine, out, transparent, width, height, fps, frames, duration, hasAudio, cached, warnings }`.
- Exit: `0`; `1` for invalid options/paths or Blender/FFmpeg render failure; `2` when Blender or FFmpeg/ffprobe is missing.

```bash
bayaan vfx render --preset title-3d --text "LAUNCH" --material emissive --draft --cache --out out/hero-title.mov --scene-id scene01 --json
bayaan vfx render --preset device-stage --framing hero --lighting studio --texture media/screen.png --draft --cache --out out/device.mp4 --json
bayaan vfx render --preset filmic-grade --input out/video.mp4 --out out/filmic.mp4 --exposure 0.25 --bloom 0.4 --look agx --cache --json
```

## `bayaan route`

Inspect detected local capabilities (`bayaan doctor`) and recommend the optimal engine tier (Tier 0–3),
graceful fallback, skill, and exact Bayaan command sequence for one editing intent or all intents.

```text
bayaan route [intent] [--project <dir>]
```

| Argument / Option | Default | Meaning |
|---|---|---|
| `[intent]` | `all` | Optional intent: `all`, `motion-graphics`, `footage-edit`, `text-behind-subject`, `hero-3d`, `filmic-finish`, or `nle-handoff` |
| `--project <dir>` | current directory | Project directory to inspect for Remotion and STT configuration |

- Always routes to the highest-fidelity locally available backend (`BAYAAN_MATTE_CMD` → RVM ONNX → chroma/luma; `melt` → `ffmpeg`; Blender (`4.2+`/`5.x` recommended; older installs routed with an upgrade hint) → Remotion / `bayaan grade`) and includes actionable `upgradeHint` guidance when a fallback is used.
- `--json`: `{ ok, intent, availableTiers: { tier0, tier1, tier2, tier3 }, recommendations: [{ intent, tier, engine, fallbackUsed, primarySkill, supportingSkills, commands, notes, upgradeHint }] }`.
- Exit: `0`; `1` for an unknown intent or missing `--project` directory.

```bash
bayaan route --json
bayaan route text-behind-subject --json
bayaan route hero-3d --project video --json
```

## `bayaan remux-audio`

Replace a rendered video's audio track losslessly using a Remotion WAV render (or `--audio <file>`).

```text
bayaan remux-audio --video <file> --out <file> [--audio <file>] [--project <dir>] [--entry <file>]
                   [--composition <id>] [--loudnorm <lufs>] [--true-peak <dbfs>]
```

- Uses `-c:v copy` and verifies output `frameCount` matches input.
- With `--loudnorm` (−70 to −5 LUFS), applies `loudnorm` followed by `alimiter=...:level=disabled`.
  The mastered track is padded or trimmed to the video length. Bayaan measures the encoded export
  with `ebur128` and retries from the original up to five passes. It refuses to replace the output
  if the true peak cannot be verified below the ceiling (−9 to 0 dBTP, default −1), including
  silent input. A loudness miss over 0.5 LU is a warning; peak safety takes priority.
- `--json`: `{ ok, video, out, audioSource, duration, frameCount, inputFrameCount, frameCountMatch, loudnorm, truePeakDbfs, measured?, elapsedMs, warnings }`.
  `measured` contains `integratedLufs`, `truePeakDbfs` and `passes` when mastering is enabled.

## `bayaan patch`

Re-render and frame-accurately splice one inclusive `START-END` range into an existing render without a full re-render.

```text
bayaan patch --video <file> --frames <start-end> --out <file> [--keep-audio] [--patch-video <file>]
             [--project <dir>] [--entry <file>] [--composition <id>]
```

- Supports start (`0-N`), interior (`A-B`), and tail (`N-EOF`) ranges and verifies resolution, fps, and exact output frame count.
- `--json`: `{ ok, video, out, frames, keepAudio, duration, frameCount, inputFrameCount, frameCountMatch, elapsedMs, warnings }`.

## `bayaan audit`

Pre-render audit of a Remotion project for missing media assets, EOF overflows, truncated audio, duplicate clips,
overlapping unmuted source audio windows, and `@remotion/*` dependency version mismatches.

```text
bayaan audit [dir] [--check-captions <render>] [--provider <name>]
```

- Exits `0` when no errors are found (`warning` items such as duplicate clips, truncated audio, or caption mismatches still print);
  exits `1` when errors are found so it can gate renders/CI.
- `--check-captions <render>` transcribes `<render>` with the configured STT provider and compares `src/lyrics.ts`
  cues for word mismatches or clipped trailing words (skips cleanly with a warning when STT is not configured).
- `--json`: `{ ok, project, fps, scannedUsages, remotionVersions, findings, summary }`.

## `bayaan render-range`

Render only the frames of a Remotion composition needed to sample one time range.

```text
bayaan render-range --from <seconds> --to <seconds> [--fps <fps>] [--composition <id>] [--entry <file>] [--project <dir>]
```

| Option | Default | Meaning |
|---|---|---|
| `--from <seconds>` | | Range start |
| `--to <seconds>` | | Range end (exclusive) |
| `--fps <fps>` | the composition fps | Sampling frame rate |
| `--composition <id>` | | Composition id; required when the project registers several |
| `--entry <file>` | `src/index.ts` | Remotion entry point, relative to the project |
| `--project <dir>` | current directory | Remotion project directory |

Uses the project's own `@remotion/cli` and renders only the needed frames in one call. The frame for timestamp
`t` is the one on screen at `t`.

- Writes `<project>/.bayaan/renders/<from>-<to>@<fps>/`: JPGs with the same timestamp names as `analyze` frames
  (`t000012.250.jpg`) and a `meta.json` (composition, range, fps, strategy, Remotion version, frame list).
- `--json`: `{ ok, project, entry, composition, range, fps, frameCount, renderedFrames, strategy, outDir, meta, frames }`.
- Exit: `0`; `1` for an invalid range or composition; `2` when Remotion is not installed (run `npm install`).

```bash
bayaan render-range --from 6 --to 8 --fps 30
```

## `bayaan diff`

Compare one time range of the render against the reference: side-by-side grids, `metrics.json` and `report.md`.

```text
bayaan diff --from <seconds> --to <seconds> [--fps <fps>] [--ref <name|video>] [--render <video>]
            [--project <dir>] [--composition <id>] [--entry <file>] [--threshold <score>]
```

| Option | Default | Meaning |
|---|---|---|
| `--from <seconds>` | | Range start |
| `--to <seconds>` | | Range end (exclusive) |
| `--fps <fps>` | `10` | Sampling rate for the metrics and side-by-side pairs |
| `--ref <name\|video>` | the only analyzed reference | Analyzed reference name (its `meta.json` records the source video) or a reference video file |
| `--render <video>` | render from the project | An already-rendered video on the same timeline |
| `--project <dir>` | current directory | Remotion project directory |
| `--composition <id>` | | Composition id when rendering from the project |
| `--entry <file>` | | Remotion entry point when rendering from the project |
| `--threshold <score>` | `0.3` | Drift score (0-1) above which the command exits 3 |

Without `--render`, the range is rendered from the project via `render-range` (needs `npm install` in the project).
Drift score: 0 (identical structure) to 1; weights cuts 0.4, motion 0.4, luma 0.1, palette 0.05, SSIM 0.05.

Writes `.bayaan/diffs/<from>-<to>@<fps>/`:

| File | Contents |
|---|---|
| `report.md` | For the agent: verdict (OK / DRIFT), component scores, worst sub-windows, hints, cut table, images, next commands |
| `metrics.json` | Same data plus per-sample series |
| `grid-NN.jpg` | Side-by-side frames, reference left, render right |
| `render.mp4` | The rendered clip, when rendered from the project |

- `--json`: the `metrics.json` content plus `ok`, `outDir`, `files`.
- Exit: `0` at or under the threshold; `3` above it; `1` / `2` as usual.

```bash
bayaan diff --from 6 --to 8
bayaan diff --from 22.8 --to 25.2 --threshold 0.25
bayaan diff --ref ref.mp4 --render out/video.mp4 --from 6 --to 8
```

## `bayaan check`

Whole-video coarse diff that ranks sliding windows by drift.

```text
bayaan check [--window <seconds>] [--fps <fps>] [--top <n>] [--ref <name|video>] [--render <video>]
             [--project <dir>] [--composition <id>] [--entry <file>] [--threshold <score>]
```

| Option | Default | Meaning |
|---|---|---|
| `--window <seconds>` | `2` | Window length; windows overlap by half |
| `--fps <fps>` | `4` | Sampling rate of the drift signals |
| `--top <n>` | `5` | Number of worst distinct windows to list |
| `--ref <name\|video>` | the only analyzed reference | As for `diff` |
| `--render <video>` | render the whole composition | As for `diff` |
| `--project <dir>` | current directory | Remotion project directory |
| `--composition <id>` | | Composition id when rendering from the project |
| `--entry <file>` | | Remotion entry point when rendering from the project |
| `--threshold <score>` | `0.35` | Window drift score (0-1) above which the command exits 3 |

Both videos are measured once; windows are scored from those signals.

- Writes `.bayaan/diffs/check/report.md` and `metrics.json`: overall score, the worst windows ranked with hints, and
  `next:` lines with a ready-made `zoom` and `diff` command for each. An isolated early or late cut
  with an aligned next cut can also get a `timeline roll --dry-run` suggestion when `src/timeline.ts`
  confirms a movable boundary. This never applies an edit. If comparing a saved render, point
  `--project` at the matching project and verify the render is current.
- `--json`: the `metrics.json` content plus `ok`, `outDir`, `files`.
- Exit: `0` when every window is at or under the threshold; `3` otherwise; `1` / `2` as usual.

```bash
bayaan check
bayaan check --top 10 --json
bayaan check --ref ref.mp4 --render out/video.mp4
```

Thresholds and weights are explained in [calibration.md](calibration.md); reading reports is covered in
[workflow.md](workflow.md#reading-reportmd).

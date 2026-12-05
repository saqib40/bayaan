<!-- markdownlint-disable MD013 -->
# Reference-to-Remotion toolkit — Bayaan v1

Status: Approved
Upstream: none (personal open-source project)

## Authority & change management

This document is authoritative for the v1 scope, CLI surface, workspace layout, and skill set. Order of updates: this spec → `docs/cli-reference.md` → code → tests. Skill content under `skills/` must stay consistent with the workflow described here.

## Overview

Bayaan turns a reference video into a brand's own Remotion video that inherits the reference's pacing, cuts, and motion feel without copying its content. It is distilled from a workflow used across roughly ten hand-built ads: break the reference into frames with ffmpeg at a chosen fps, have a coding agent study them, write a brief, recreate the video 1:1 in Remotion as a checkpoint, then improvise.

The most expensive step today is the repair loop. When a time range of the render drifts from the reference, the author manually asks the agent to re-extract that range at a higher fps so it can understand the motion more deeply, then fix and re-check. Bayaan makes that loop a first-class, deterministic tool.

Glossary:

| Term | Meaning |
|---|---|
| Reference | A third-party video used as stylistic inspiration. Never redistributed. |
| Recreation | A 1:1-timed Remotion composition matching the reference structure, committed as a checkpoint. |
| Range | A `[from, to]` time window in seconds, shared by reference and render because v1 timing is 1:1. |
| Zoom | High-fps re-extraction of a single range for deep analysis. |
| Drift | Measured structural difference between reference and render over a range. |

## Context & ownership

| Artifact | Role | Notes |
|---|---|---|
| `packages/cli` | `bayaan` npm package and binary | TypeScript, ESM, Node 20+ |
| `skills/` | Agent Skills sources (`SKILL.md`) | Installed into projects by `bayaan init` |
| `examples/` | Recipes derived from the `nayaab-ads` repository | No third-party reference media |
| `docs/` | Quickstart, CLI reference, workflow guide, licensing notes | |

## Goals

- A deterministic CLI (no LLM calls) that analyzes a reference, scaffolds a Remotion project, and diffs render against reference by time range.
- Agent skills that teach Claude Code, GitHub Copilot, Cursor, and OpenCode the end-to-end workflow, with the repair loop at its core.
- Works out of the box on Windows and macOS (x64 and arm64) and Linux without a manual ffmpeg install.
- Free and open source (MIT).

## Non-goals

- A built-in LLM agent for developers without a coding agent. Planned for phase 2 as `bayaan make` with a bring-your-own API key.
- A local web UI for non-technical creators. Planned for phase 3.
- Any hosted service, account system, or telemetry.
- Bundling, downloading, or uploading reference media.
- Remapped (non-1:1) timing diffs. v1 assumes the recreation shares the reference timeline.

## Rejected approaches

| Approach | Reason rejected |
|---|---|
| Skills only, no CLI | Agents re-invent ffmpeg incantations each time; results are inconsistent and hard to diff. Deterministic tools make the skills short and reliable. |
| CLI with built-in LLM in v1 | Widens scope to model/provider handling before the core loop is proven. Deferred to phase 2. |
| Hosted SaaS | Conflicts with the open-source, local-only stance and reference-media copyright concerns. |
| Requiring a system ffmpeg | Too much friction on Windows and macOS for the target audience. |
| SSIM as the primary drift signal | Recreations intentionally differ in content, so pixel similarity is noisy. Structural signals rank better. |
| Duplicating Remotion coding guidance in Bayaan skills | The official `remotion-best-practices` skill already covers it; Bayaan skills defer to it. |

## Intended behavior / functional design

### Workflow

```mermaid
flowchart LR
  A[bayaan analyze] --> B[Agent writes style spec + brief]
  B --> C[bayaan new]
  C --> D[Agent recreates 1:1]
  D --> E[bayaan check]
  E -->|worst range| F[bayaan zoom]
  F --> G[Agent fixes scene]
  G --> H[bayaan diff on range]
  H -->|still drifting| F
  H -->|under threshold| E
  E -->|all ranges OK| I[Commit recreation checkpoint]
  I --> J[Agent improvises with brand remap]
```

### Workspace

All commands read and write `.bayaan/` at the project root. `bayaan init` (and the `bayaan new` scaffold) add the regenerable `.bayaan/` output (frames, zoom, diffs, renders) and reference media patterns (contact sheet, extracted reference audio) to `.gitignore`; the small reference JSON files, style spec and brief stay tracked.

| Path | Contents |
|---|---|
| `.bayaan/reference/<name>/meta.json` | ffprobe metadata: duration, fps, resolution, audio streams |
| `.bayaan/reference/<name>/frames/<fps>/` | Extracted frames, timestamp-named |
| `.bayaan/reference/<name>/scenes.json` | Detected cuts with timestamps and scores |
| `.bayaan/reference/<name>/beats.json` | Audio onset times from an energy envelope |
| `.bayaan/reference/<name>/palette.json` | Dominant colors per scene |
| `.bayaan/reference/<name>/contact-sheet.jpg` | One-image overview of the whole reference |
| `.bayaan/zoom/<from>-<to>@<fps>/` | High-fps frames, motion contact sheet, frame-difference strip |
| `.bayaan/renders/<from>-<to>@<fps>/` | Composition frames from `bayaan render-range`, timestamp-named like analyze frames, plus `meta.json` |
| `.bayaan/diffs/<from>-<to>@<fps>/` | Side-by-side grids (`grid-NN.jpg`), `metrics.json`, `report.md` (and `render.mp4` when rendered from the project) |
| `.bayaan/diffs/check/` | Whole-video `metrics.json` and `report.md` from `bayaan check` |
| `.bayaan/style-spec.md`, `.bayaan/brief.md` | Agent-authored style spec and brand brief. The scene-to-range mapping lives in the scaffolded project's `src/timeline.ts` (per-scene `refRange`) |

### Diff signals

Ranking of drifting ranges uses structural signals first: cut-time offsets between reference and render, motion-energy curves (mean absolute frame difference over time), and luminance/palette rhythm per scene. SSIM per frame is reported as a secondary signal. `report.md` is written for an agent to read: ranked ranges, numeric deltas, and paths to the side-by-side images. Thresholds are calibrated against the existing projects in the `nayaab-ads` repository.

Both videos are decoded once, in a single ffmpeg run per command (never per window), scaled to the reference aspect ratio:

- **Cuts:** the per-frame `scene` score; a candidate's strength is its prominence over the median of neighbouring non-repeated frames, so continuous fast motion (zooms) is not a run of cuts. Prominence ≥ 0.3 is a cut; ≥ 0.15 only confirms a cut in the other video. Cuts are aligned in order by dynamic programming (tolerance 0.75s); a matched cut is penalized linearly from 0.04s to 0.5s of offset, a missing/extra cut fully. Cut scanning is padded by the tolerance so cuts near the range edges still pair.
- **Motion:** mean absolute luma difference between consecutive frames at ≥30 fps (48×48 px), averaged per sample; scored on `log2(1 + energy)` (relative mean delta and curve correlation), so moving vs still matters more than how busy the footage is.
- **Luma / palette rhythm:** correlation of the brightness curve and of brightness / dominant-colour *changes*. Absolute brightness and colour are reported but not scored, because a brand recreation changes them on purpose.
- **SSIM:** ffmpeg `ssim` per sample, `1 - mean`.

Drift score = 0.4·cuts + 0.4·motion + 0.1·luma + 0.05·palette + 0.05·ssim (each 0..1). `diff` exits 3 when the range score exceeds 0.3, `check` when any 2s window (step 1s, 4 fps) exceeds 0.35. Calibration numbers: `docs/calibration.md`.

### ffmpeg resolution

Binary lookup order: `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE` environment variables, then a system binary if `bayaan doctor` confirms the required filters, then the binaries from the `@ffmpeg-installer/ffmpeg` and `@ffprobe-installer/ffprobe` dependencies (per-platform optional dependencies, no install scripts). There is no bundled binary for Windows on arm64.

### Skill installation

`bayaan init` detects (from project markers) or prompts for the agents in use and copies the same `SKILL.md` sources, with their `references/`, to each agent's project-level skills location (`.claude/skills/`, `.github/skills/`, `.cursor/skills/`, `.opencode/skills/`); `--agents cursor-rules` is an opt-in fallback for Cursor versions before Agent Skills support, writing `.cursor/rules/<name>.mdc` rules. Re-running `init` updates skills in place and is idempotent: it only writes inside `bayaan-*` skill folders and never deletes files. The skills ship in the npm package (copied from the repo-root `skills/` at `prepack`).

## Interfaces & contracts

### CLI commands

| Command | Behavior |
|---|---|
| `bayaan doctor` | Reports Node, ffmpeg/ffprobe source and capabilities, Remotion presence |
| `bayaan init [--agents <list>] [--dir <project>] [--yes]` | Installs skills for the detected/prompted/listed agents and appends the `.gitignore` entries of the `new` scaffold; reports created/updated/unchanged per file |
| `bayaan analyze <video> [--fps 4] [--name] [--scene-threshold 0.3]` | Produces the reference workspace described above |
| `bayaan zoom <video> --from <s> --to <s> [--fps 30] [--out <dir>]` | High-fps extraction of one range with motion aids: timestamp-named frames, labelled motion sheet (labels need ffmpeg `drawtext`), frame-difference strip, and `meta.json` with per-frame motion energy |
| `bayaan new [dir] --from-ref <name> [--force]` | Scaffolds Remotion (from `packages/cli/templates/remotion`): `timeline.ts` as single source of timing truth (per-scene frames plus `refRange` seconds, beats in frames), `theme.ts` from the palette, one scene stub per detected cut, reference audio extracted to `public/audio/` and wired, fps and resolution matched. `dir` defaults to the cwd. The reference is read from `<dir>/.bayaan/reference/<name>/`, else copied there from `./.bayaan/reference/<name>/`. Refuses a non-empty `dir` (ignoring `.bayaan/`, `.git/`) without `--force`; with `--force` backs up differing files and merges an existing `.gitignore`; never runs `npm install`; prints the Remotion license notice |
| `bayaan render-range --from <s> --to <s> [--fps] [--composition <id>] [--entry src/index.ts] [--project <dir>]` | Renders only the composition frames needed to sample `[from, to)` at `--fps` (default: composition fps) via the project's own `@remotion/cli` (one `remotion render --sequence --frames=<list>` call), into `<project>/.bayaan/renders/<from>-<to>@<fps>/` as JPGs with the same timestamp names as `analyze` frames plus `meta.json` (composition, range, frame list). The frame for timestamp `t` is the one on screen at `t` (`floor(t × fps)`). Exits 2 when Remotion is not installed in the project |
| `bayaan diff --from <s> --to <s> [--fps 10] [--ref <name\|video>] [--render <video>] [--project <dir>] [--composition <id>] [--entry <file>] [--threshold 0.3]` | Range diff of the render against the reference into `.bayaan/diffs/<from>-<to>@<fps>/`: side-by-side grids (reference \| render, timestamp labels when `drawtext` exists), `metrics.json` (score, components, cut events, ranked sub-windows, hints, per-sample series) and an agent-facing `report.md` (verdict, worst sub-windows, concrete hints, suggested `zoom`/`diff` commands). The reference is an analyzed reference (`meta.json` records its source video) or a video path; the render is `--render <video>` or frames rendered from the project via `render-range` |
| `bayaan check [--window 2] [--fps 4] [--top 5] [--ref] [--render] [--project] [--composition] [--entry] [--threshold 0.35]` | Whole-video coarse pass: measures both videos once, scores sliding windows (step = half a window), lists the worst distinct windows with hints and next commands in `.bayaan/diffs/check/report.md` + `metrics.json` |

All commands accept `--json` for machine-readable output and `--verbose` for underlying ffmpeg commands. Exit codes: `0` success, `1` usage error, `2` missing dependency, `3` drift above threshold (for `check` and `diff`).

### Skills

| Skill | Purpose |
|---|---|
| `bayaan-workflow` | End-to-end process and phase gates, including committing the 1:1 recreation before improvising |
| `bayaan-analyze` | Reading frames, cuts, and beats; writing a style spec covering type, motion, transitions, pacing |
| `bayaan-repair-loop` | `check` → pick worst range → `zoom` → fix → `diff` until under threshold; never guess without zooming |
| `bayaan-brand-remap` | Mapping brand assets and copy onto the reference structure into `brief.md` |

## Security

- Local-only: no network calls at runtime, no uploads, no telemetry. Reference media never leaves the machine.
- Supply chain: bundled ffmpeg binaries come from `@ffmpeg-installer/ffmpeg` / `@ffprobe-installer/ffprobe`; versions are pinned exactly and the lockfile committed. The bundled ffmpeg is old (4.1, 2018), so a capable system ffmpeg is preferred, especially for untrusted media. `doctor` prints which binary is in use. Users can override with `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE`.
- All ffmpeg invocations pass arguments as arrays, never via a shell, to avoid injection through file names.
- npm releases are published from GitHub Actions with provenance.

## Dependencies on teams or services

- Remotion (rendering, project structure) and the official `remotion-best-practices` skill.
- `@ffmpeg-installer/ffmpeg`, `@ffprobe-installer/ffprobe` (and their per-platform binary packages).
- npm registry and GitHub Actions for release.

## Implementation alignment notes

Remaining work falls into: CLI foundation and ffmpeg wrapper; analysis commands; scaffolding; render and diff; skills and installer; examples; documentation; CI and release.

## Known constraints

- Remotion is free for individuals and companies of up to three people; larger companies need a Remotion company license. The README and `bayaan new` must state this.
- The bundled ffmpeg/ffprobe binaries are GPL builds (the `@ffmpeg-installer` / `@ffprobe-installer` wrappers are LGPL-2.1). Bayaan remains MIT because it depends on them rather than embedding them; third-party notices are in `packages/cli/THIRD_PARTY_NOTICES.md` and `docs/licensing.md`.
- There is no bundled ffmpeg for Windows on arm64 (native arm64 Node); those users need a system ffmpeg or `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE`.
- Beat detection in v1 uses ffmpeg energy envelopes only, not a dedicated DSP library.
- Agent skill locations differ and Cursor `SKILL.md` support is recent; the installer keeps a per-agent mapping with tests.

## Resolved notes

- Audience is all three groups (agent users, non-agent developers, creators), delivered in phases; v1 targets agent users.
- Business model: fully open source.
- v1 timing alignment is 1:1 between recreation and reference.
- ffmpeg is bundled for Windows and macOS (and Linux) rather than required as a system install.
- npm name `bayaan` was unclaimed at planning time.
- Bundled ffmpeg moved from `ffmpeg-static` / `ffprobe-static` to `@ffmpeg-installer/ffmpeg` / `@ffprobe-installer/ffprobe`, because the former download binaries in install scripts that npm 12 blocks by default. Trade-offs: older bundled ffmpeg (4.1) and no Windows arm64 binary.
- The scene-to-range mapping is `src/timeline.ts` in the scaffolded project (single source of timing truth), not `.bayaan/timeline.json`; the agent also writes `.bayaan/style-spec.md` next to the brief.
- `render-range` output (`.bayaan/renders/`) was added to the workspace table, and the command table now lists every option the CLI defines (`--scene-threshold`, `--composition`, `--entry`).

## Open questions

- Footage-based recreations (different source footage, continuous zooms) have a higher drift baseline than motion-graphics recreations; per-project threshold guidance may be needed (see `docs/calibration.md`).
- Whether Cursor needs a `.cursor/rules` fallback in practice or native `SKILL.md` support suffices.

## References

- `nayaab-ads` repository: example projects, including `joona-ad/joona-launch-video-brief.md` (brief template) and `2-viceland-inspired/skills/remotion-best-practices`.

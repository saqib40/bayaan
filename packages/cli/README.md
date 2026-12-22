<!-- Generated from the root README.md by npm run readme:sync. -->

# Bayaan

[![CI](https://github.com/saqib40/bayaan/actions/workflows/ci.yml/badge.svg)](https://github.com/saqib40/bayaan/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/bayaan.svg)](https://www.npmjs.com/package/bayaan)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/saqib40/bayaan/blob/main/LICENSE)

**Video editing tools for coding agents.**

Ask your agent to match the pacing of a reference, cut a product demo to music, or fix a late
transition without moving the rest of the video. Bayaan gives it a CLI and project skills to
measure footage, preview edits and check the result.

Your agent writes the scenes and makes creative decisions. Remotion renders the video.
Bayaan uses FFmpeg to analyze and process the media, and returns structured JSON your agent can act on.
There's no built-in coding agent or required model API key.

[Quickstart](#quickstart) · [Editing tasks](#what-to-ask-your-agent) · [Examples](https://github.com/saqib40/bayaan/tree/main/examples/) · [CLI reference](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md)

## Install

Requires Node.js 20+ and npm (plus Git if installing from source).

```bash
npm install --global bayaan
bayaan --version
bayaan doctor
```

**Check your version.** Both quickstarts work with npm `0.4.0`.
Timeline editing, `audio profile`, `audio build` and `music search` require `0.5.0` or a
[build from source](https://github.com/saqib40/bayaan/blob/main/docs/installation.md#install-from-source). If `npm view bayaan@latest version`
still reports `0.4.x`, use the source build for those features.

To try it without a global install, run `npx bayaan doctor`. [Installation and troubleshooting](https://github.com/saqib40/bayaan/blob/main/docs/installation.md)
covers bundled FFmpeg, platform support and source builds.

## Quickstart

Choose one path. Both create a `video/` folder with a Remotion project and agent skills.
Open that folder in your coding agent to build the scenes.

### Match a reference

Replace the path with a local video you have permission to use. `start` analyzes it as `ref`,
creates a timeline from its cuts and beats, and installs the project dependencies.

```bash
bayaan start /absolute/path/to/reference.mp4 video --name ref --install --yes
cd video
```

Use the prompt printed by `start`, or try:

> Follow the bayaan-workflow skill. Study the pacing and motion of "ref". Ask for my brand,
> copy and assets, then build the scenes with those materials. Keep the reference local.
> Run check, zoom and diff to repair timing. Show me the result before making creative changes.

### Start from a blank project

```bash
bayaan new video --blank --width 1080 --height 1920 --fps 30 --duration 15
cd video
npm install
bayaan init --yes
```

> Build a 15-second vertical product demo. Ask me for the screen recording and logo.
> Open with the result, show two steps, and hold the call to action for the final two seconds.
> Preview the last cut and check the export for frozen frames and clipping.

### Preview and export

In `video/`, run `npx skills add remotion-dev/skills` for the official Remotion coding guidance.
Use `npm run dev` to preview in Remotion Studio. Before exporting, replace or remove any reference
audio in `src/Main.tsx` — it's a timing guide, not a soundtrack for publication.

```bash
npm run typecheck
bayaan audit --json
npm run render
bayaan inspect out/video.mp4 --json
```

Resolve audit errors before rendering. Read the inspection warnings and watch the MP4.
`inspect` works without a reference; `check` and `diff` need one. [Full workflow](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md)

## What to ask your agent

- **Find the hook.** “Compare the first 15 seconds of these clips. Show me the cuts, pauses
  and strongest opening.” Use `analyze`, `compare` and optional [transcription](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-transcribe).
- **Sync multiple cameras.** “Identify duplicate audio tracks and align both angles to the
  interview mic.” `tracks` profiles the streams and [sync](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-sync) writes offsets.
- **Adjust the timing.** “Move just this cut” calls for a roll. “Give the title another half
  second and shift everything after it” calls for a ripple. Both support a preview (0.5.0+).
- **Mix the soundtrack.** “Duck the music under dialogue and land a sound effect on the reveal.”
  Link music and effects to scene IDs in an [audio recipe](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-audio-build) (0.5.0+).
- **Repair an export.** “Fix the last 30 frames but keep the audio.” Use [patch](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-patch)
  with `--keep-audio` for a frame range or [remux-audio](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-remux-audio) to replace only the sound.
- **Review before delivery.** “Flag missing assets, caption mismatches and audio peaks.”
  Run `audit` on the project, `inspect` on the render and `audit --check-captions` with a configured
  speech provider when the project has caption cues.

## In motion

Short excerpts from projects built with the Remotion + ffmpeg workflow behind Bayaan. These earlier projects
inspired the toolkit; they are not one-command Bayaan outputs.

Click any preview to open its full MP4 on GitHub, then use **Download raw file** to watch it locally.
All ten projects have a full video and source link.

| Preview | Preview |
|---|---|
| **Nayaab brand launch**<br>[![Geometric circles become a moving ribbon](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/nayaab-brand-launch.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-brand-launch.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-brand-launch.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/nayaab-ad-2) | **Nayaab type and particles**<br>[![A particle crowd resolves into four connected points](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/nayaab-kinetic-type.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-type-particles.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-type-particles.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/nayaab-ad-1) |
| **Joona product launch**<br>[![Animated typography introduces Joona and its dictation interface](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/joona-product-launch.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/joona-product-launch.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/joona-product-launch.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/joona-ad) | **Kerala brand film**<br>[![Kerala photography and typography form a moving design collage](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/kerala-brand-film.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/kerala-brand-film.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/kerala-brand-film.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/kerala) |
| **Bruness-inspired typography**<br>[![Photographic letterforms move across a dark background](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/bruness-inspired.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/bruness-inspired.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/bruness-inspired.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/1-bruness-inspired-ad) | **Viceland-inspired type**<br>[![Bold repeating headlines slide and distort](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/viceland-inspired.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/viceland-inspired.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/viceland-inspired.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/2-viceland-inspired) |
| **Cafe montage**<br>[![Portrait cafe clips and photographs animate over a white canvas](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/cafe-let-it-rip.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-let-it-rip.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-let-it-rip.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/chayoos/remotion-video) | **Cafe Droste loop**<br>[![Nested cafe photographs zoom into one another](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/cafe-droste.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-droste.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-droste.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/chayoos-2/remotion-recreation) |
| **Doraemon: Ginny**<br>[![A family scene transitions into a bold editorial layout](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/doraemon-ad.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/doraemon-ad) | **Doraemon: Ankit**<br>[![A food scene transitions into a playful editorial layout](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/doraemon-ad-2.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad-2.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad-2.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/doraemon-ad-2) |

Previews are silent loops. The particle preview holds the final four points for two seconds; the full film is
unchanged. Some full videos contain fast cuts or flashing imagery. Browse the
[complete video catalog](https://github.com/saqib40/nayaab-ads/blob/main/showcase/README.md), or start with Bayaan's
[buildable examples](https://github.com/saqib40/bayaan/tree/main/examples/). [Clip sources and encoding details](https://github.com/saqib40/bayaan/blob/main/docs/media/README.md).

## Supported agents

`bayaan start` and `bayaan init` accept `--agents` to select a target, for example `--agents agents`
for Codex. `--yes` skips the prompt: it uses detected agents, or all default targets if none are detected.
Re-run `bayaan init` in an existing project to refresh the installed skills after upgrading.

| Agent | `--agents` value | Skills folder | Detected by |
|---|---|---|---|
| Claude Code | `claude` | `.claude/skills/` | `.claude/`, `CLAUDE.md` |
| GitHub Copilot | `copilot` | `.github/skills/` | `.github/copilot-instructions.md`, `.github/` |
| Cursor (2.4+) | `cursor` | `.cursor/skills/` | `.cursor/`, `.cursorrules` |
| OpenCode | `opencode` | `.opencode/skills/` | `.opencode/`, `opencode.json(c)` |
| Codex, Antigravity and other Agent Skills clients | `agents` | `.agents/skills/` | `.agents/`, `.agent/` |
| Cursor before 2.4 | `cursor-rules` (opt-in) | `.cursor/rules/<name>.mdc` | never auto-detected |

Skills: `bayaan-workflow` (phases and gates), `bayaan-analyze` (style spec), `bayaan-repair-loop` (check → zoom →
fix → diff), `bayaan-brand-remap` (brief). For Remotion code itself they defer to the official
`remotion-best-practices` skill.

## Timeline and audio editing

If the next cut is already correct, preview a [roll edit](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-timeline-roll):
`bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json`. This moves one cut,
rebuilds linked audio and keeps the total length fixed. Omit `--dry-run` to apply.

Preview a [ripple edit](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-timeline-retime) with
`bayaan timeline retime --scene scene01 --frames 105 --dry-run --json`. Omit `--dry-run` to set the
scene length to 105 frames, shift later scenes and beats, and rebuild linked audio.

Use `bayaan audio profile <track> --json` to find energy changes in local music. Map sections and
effects to scene IDs in `.bayaan/audio.json`, then run `bayaan audio build --json`.
It writes music and effects stems, a mix with optional dialogue ducking and mastering, and credits.
See the [audio recipe](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-audio-build). Optional `bayaan music search`
sends a search query, not your media, to Openverse.

## Requirements

- **Node.js 20+.**
- **ffmpeg/ffprobe:** bundled through npm for Windows (x64), macOS (x64, arm64) and Linux (x64, arm64), so no manual
  install is needed. Bayaan uses, in order: `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE`, a system ffmpeg on `PATH` that has
  the required filters, then the bundled binaries. `bayaan doctor` shows which one is in use.
  - The bundled ffmpeg is an older static build (4.1–4.4). Prefer a current system ffmpeg, especially for untrusted media.
  - **Windows on ARM** (native arm64 Node) has no bundled binary: install ffmpeg or set `BAYAAN_FFMPEG` and
    `BAYAAN_FFPROBE`.
  - Do not install with `--omit=optional`: the bundled binaries are optional dependencies.
- **Remotion** is installed by `npm install` inside the project `bayaan new` creates, not with Bayaan.

## Documentation

- [Installation](https://github.com/saqib40/bayaan/blob/main/docs/installation.md): npm & source install, Windows/macOS/Linux notes and troubleshooting.
- [Workflow guide](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md): end to end, with a worked example, report reading and the repair loop.
- [CLI reference](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md): every command, option, output and exit code.
- [Licensing](https://github.com/saqib40/bayaan/blob/main/docs/licensing.md): Bayaan, ffmpeg, Remotion and reference media.
- [Drift calibration](https://github.com/saqib40/bayaan/blob/main/docs/calibration.md): how the `diff` and `check` thresholds were chosen.
- [Performance & evaluation](https://github.com/saqib40/bayaan/blob/main/docs/performance-testing.md): signal calibration, runtime benchmarks and agent evals.
- [Design](https://github.com/saqib40/bayaan/blob/main/docs/design/bayaan-v1-design.md): v1 scope and decisions.
- [Contributing](https://github.com/saqib40/bayaan/blob/main/CONTRIBUTING.md).

## Examples

[`examples/`](https://github.com/saqib40/bayaan/tree/main/examples/) has two buildable Remotion projects made with this workflow, with the real `check`
results before and after repair:

- [`nayaab-brand-launch`](https://github.com/saqib40/bayaan/tree/main/examples/nayaab-brand-launch/): 60 s motion-graphics brand launch.
- [`cafe-photo-montage`](https://github.com/saqib40/bayaan/tree/main/examples/cafe-photo-montage/): 15 s vertical photo montage (footage-heavy).

## Licensing

Bayaan is [MIT](https://github.com/saqib40/bayaan/blob/main/LICENSE). The bundled ffmpeg/ffprobe binaries are GPL builds installed as separate npm packages.
Projects generated by `bayaan new` use Remotion, which has its own license: free for individuals and companies of
up to 3 people, a company license otherwise (<https://remotion.dev/license>). Reference videos are third-party
media and your responsibility: keep them local and never publish them. Details: [docs/licensing.md](https://github.com/saqib40/bayaan/blob/main/docs/licensing.md)
and [THIRD_PARTY_NOTICES.md](https://github.com/saqib40/bayaan/blob/main/packages/cli/THIRD_PARTY_NOTICES.md).

## Limits and privacy

Breaking changes are possible before 1.0. `check` and `diff` compare a render and reference on a shared
clock. Bayaan does not write the finished scenes for you. Installation and the first Remotion render
need network access for dependencies and a browser. Reference analysis runs locally by default.
[Transcription](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-transcribe) can send media to a configured cloud provider;
use `--provider local` or import subtitles to keep transcription local.

Bayaan has no telemetry. Your coding agent has its own data settings; check them before sharing media.

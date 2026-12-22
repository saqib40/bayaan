<!-- Generated from the root README.md by npm run readme:sync. -->

# Bayaan

[![CI](https://github.com/saqib40/bayaan/actions/workflows/ci.yml/badge.svg)](https://github.com/saqib40/bayaan/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/bayaan.svg)](https://www.npmjs.com/package/bayaan)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/saqib40/bayaan/blob/main/LICENSE)

Turn a reference video into your own Remotion video: analyze it, recreate it 1:1 with your coding agent, measure
the drift, repair it, then improvise.

## What it does

Bayaan is a deterministic CLI (no LLM inside) plus a set of agent skills. The CLI does the measuring; your coding
agent (Claude Code, GitHub Copilot, Cursor or OpenCode) does the creative work by following the skills.

- `bayaan start` runs `analyze`, `new` and `init` in one step (add `--install` to run `npm install` too).
- `bayaan analyze` breaks a reference into timestamped frames, cuts, beats, a palette and a contact sheet.
- `bayaan new` scaffolds a Remotion project with the reference's size, fps, duration, cuts, palette and audio
  already wired into `src/timeline.ts` and one scene stub per cut.
- `bayaan check` ranks the time windows where your render drifts from the reference; `bayaan zoom` re-extracts one
  range at high fps so the agent can see the motion; `bayaan diff` verifies a fix on that range.
- `bayaan init` installs the skills that teach your agent this loop.

```text
Check 0.00–60.07s (60 windows of 2s @ 4 fps): DRIFT — 2 window(s) above 0.35
  1. 23.00–25.00s  score 0.605 ⚠  (cuts)  Reference cut at 23.20s has no matching cut in the render — add the cut or check the scene durations before it.
  2. 40.00–42.00s  score 0.428 ⚠  (motion)  Render has much less motion 41.00s–41.75s (reference energy 4.10 vs render 0.12) — check easing/duration, a frozen element or an animation that ends too early.
  report:  .bayaan/diffs/check/report.md
  next:    bayaan diff --from 22.80 --to 25.20 --fps 10
```

The reference is inspiration for pacing, cuts and motion. The final video uses your own brand, copy, assets and
music.

## Install

Requires Node.js 20+ and npm (plus Git if installing from source).

```bash
npm install --global bayaan
bayaan --version
bayaan doctor
```

**Check your version.** This README follows `main`. The quickstart works with npm `0.4.0`.
Timeline editing, `audio profile`, `audio build` and `music search` require `0.5.0` or a
[build from source](https://github.com/saqib40/bayaan/blob/main/docs/installation.md#install-from-source). If `npm view bayaan@latest version`
still reports `0.4.x`, use the source build for those features.

Or run without a global install via `npx bayaan doctor`. The package includes all four skills and the bundled
ffmpeg/ffprobe dependencies. See [installation and troubleshooting](https://github.com/saqib40/bayaan/blob/main/docs/installation.md) for source builds,
permissions, PATH and platform notes.

## Quickstart

In a folder where you want to create your video project, point `bayaan start` at a local reference video you have
permission to use:

```bash
bayaan start /absolute/path/to/reference.mp4 video --name ref --install --yes
cd video
npx skills add remotion-dev/skills
```

Or run each step individually (`bayaan doctor`, `bayaan analyze`, `bayaan new`, `npm install`, `bayaan init`).
Replace the video path with your own (on Windows, for example, `"C:\Videos\reference.mp4"`). Reference videos must
be local files. `--name ref` fixes the reference name used below. `--yes` skips prompts, installing skills
for detected agents or the default targets if none are detected. Use `--agents` to choose a target.
`npx skills add remotion-dev/skills`
adds the official `remotion-best-practices` skill that Bayaan defers to for Remotion code.

Open `video/` in your coding agent and give it this prompt:

> Follow the bayaan-workflow skill. The reference is already analyzed as "ref" and this Remotion project is
> scaffolded. Study the reference, ask me for my brand, copy and assets, write the style spec and brief, then
> build the scenes. Use check, zoom and diff to repair timing and motion. Stop for review before committing
> the 1:1 checkpoint or improvising. Keep all reference media local.

Run `npm run dev` in `video/` to preview. Replace or remove the reference audio timing guide in
`src/Main.tsx` before exporting with `npm run render`. The scaffold contains
placeholders, not a finished recreation. Once the agent has built the scenes, run `bayaan check`; use the report's
suggested `zoom` and `diff` commands to repair the worst range. A drift result exits with code 3; that is feedback,
not an installation failure. Full walkthrough: [docs/workflow.md](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md).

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

`bayaan init` detects the agents in use from project markers (or prompts, or takes `--agents`) and copies the same
skills to each agent's project skills folder.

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

## Status

Breaking changes are possible before 1.0. `check` and `diff` compare a render and reference on a shared
clock. Bayaan does not write the finished scenes for you. Installation and the first Remotion render
need network access for dependencies and a browser. Reference analysis runs locally by default.
[Transcription](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-transcribe) can send media to a configured cloud provider;
use `--provider local` or import subtitles to keep transcription local.

## Roadmap

- **Phase 2:** `bayaan make`, a built-in agent for developers without a coding agent (bring your own API key).
- **Phase 3:** a local web UI for non-technical creators.

No hosted service, accounts or telemetry are planned.

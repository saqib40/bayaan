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

[Quickstart](#quickstart) · [Repair a cut](#repair-one-late-cut) · [Examples](#examples) · [CLI reference](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md)

## Install

Requires Node.js 20+ and npm (plus Git if installing from source).

```bash
npm install --global bayaan
bayaan --version
bayaan doctor
```

**Check your version.** Both quickstarts work with `bayaan@0.4.0`. Timeline editing,
`audio profile`, `audio build` and `music search` require `0.5.0` or later.
If `npm view bayaan@latest version` still reports `0.4.x`, [build from source](https://github.com/saqib40/bayaan/blob/main/docs/installation.md#install-from-source)
and check `bayaan timeline --help` for the new commands.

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

## Repair one late cut

> The first cut feels late. Match the reference without shifting the second cut or the end of the video.

In our 10-second test montage, `bayaan check --json` finds the first cut at **3.40 s instead of
3.00 s**. The second cut is correct at 6.00 s. A ripple would move both, so the agent needs a
[roll edit](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-timeline-roll) (0.5.0+).

At the project's 30 fps, that's frame 102 → 90. Use the project frame rate, not the `check`
sampling rate. From the project folder, preview the change:

```bash
bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json
```

Check the two scene IDs, `delta: -12`, `newDuration: 300` and any audio warnings. If they
match the intended edit, apply it and compare the updated project to the reference:

```bash
bayaan timeline roll --from-frame 102 --to-frame 90 --json
bayaan diff --from 2.8 --to 3.6 --json
bayaan check --json
```

The first scene loses 12 frames and the second gains 12. The next cut stays at frame 180.
The [automated replay](https://github.com/saqib40/bayaan/blob/main/docs/performance-testing.md#roll-edit-ripple-edit-and-unsupported-builds)
checks the saved timeline and decodes the rebuilt audio: the music now starts at 3 s,
the sound effect stays at 6 s and the mix still lasts 10 s.

**Want later cuts to move too?** Preview a [ripple edit](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#bayaan-timeline-retime)
with `bayaan timeline retime --scene scene01 --frames 105 --dry-run --json`. Here `105` is the
new scene length, not a frame offset.

## For coding agents

- Run `bayaan --help` to discover commands and `bayaan diff --help` for options. Use `--json`
  for one result on stdout. Read `warnings` even on success.
- `check` ranks drift against a reference. Follow `top[].next` for `zoom`, `diff` and, when the
  timeline confirms an isolated mismatch, a roll preview. Exit `3` means drift, not a crash.
  `0` means success, `1` an error and `2` a missing dependency. [Exit codes](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md#exit-codes)
- Edit scene timing in `src/timeline.ts`. Preserve `refRange` and preview timeline edits before
  applying them. For linked music and effects, run `bayaan audio profile song.wav --json`, write
  `.bayaan/audio.json` and run `bayaan audio build --json` (0.5.0+). Timeline edits rebuild the mix.
- Recheck the changed range and then the full project. If using `--render`, regenerate the file
  first. A low drift score measures structural similarity, not creative quality.

## Examples

Two [buildable Remotion projects](https://github.com/saqib40/bayaan/tree/main/examples/) include the briefs and before/after `check` results:

- [Nayaab brand launch](https://github.com/saqib40/bayaan/tree/main/examples/nayaab-brand-launch/) — four repairs bring a 60-second motion graphics piece under the drift threshold.
- [Cafe photo montage](https://github.com/saqib40/bayaan/tree/main/examples/cafe-photo-montage/) — zooming reveals a 0.10-second cut error in a vertical edit.

### In motion

These silent previews come from earlier projects that inspired Bayaan, not one-command outputs.
Click a preview for the full MP4 on GitHub, then choose **Download raw file**. Some videos
contain fast cuts or flashing imagery.

| Preview | Preview |
|---|---|
| **Nayaab brand launch**<br>[![Geometric circles become a moving ribbon](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/nayaab-brand-launch.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-brand-launch.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-brand-launch.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/nayaab-ad-2) | **Nayaab type and particles**<br>[![A particle crowd resolves into four connected points](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/nayaab-kinetic-type.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-type-particles.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-type-particles.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/nayaab-ad-1) |

<details>
<summary>Eight more previews and project sources</summary>

| Preview | Preview |
|---|---|
| **Joona product launch**<br>[![Animated typography introduces Joona and its dictation interface](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/joona-product-launch.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/joona-product-launch.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/joona-product-launch.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/joona-ad) | **Kerala brand film**<br>[![Kerala photography and typography form a moving design collage](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/kerala-brand-film.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/kerala-brand-film.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/kerala-brand-film.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/kerala) |
| **Bruness-inspired typography**<br>[![Photographic letterforms move across a dark background](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/bruness-inspired.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/bruness-inspired.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/bruness-inspired.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/1-bruness-inspired-ad) | **Viceland-inspired type**<br>[![Bold repeating headlines slide and distort](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/viceland-inspired.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/viceland-inspired.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/viceland-inspired.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/2-viceland-inspired) |
| **Cafe montage**<br>[![Portrait cafe clips and photographs animate over a white canvas](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/cafe-let-it-rip.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-let-it-rip.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-let-it-rip.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/chayoos/remotion-video) | **Cafe Droste loop**<br>[![Nested cafe photographs zoom into one another](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/cafe-droste.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-droste.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-droste.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/chayoos-2/remotion-recreation) |
| **Doraemon: Ginny**<br>[![A family scene transitions into a bold editorial layout](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/doraemon-ad.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/doraemon-ad) | **Doraemon: Ankit**<br>[![A food scene transitions into a playful editorial layout](https://raw.githubusercontent.com/saqib40/bayaan/main/docs/media/doraemon-ad-2.gif)](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad-2.mp4)<br>[Full video](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad-2.mp4) / [Source](https://github.com/saqib40/nayaab-ads/tree/main/doraemon-ad-2) |

</details>

[Complete video catalog](https://github.com/saqib40/nayaab-ads/blob/main/showcase/README.md) · [Clip sources and encoding details](https://github.com/saqib40/bayaan/blob/main/docs/media/README.md)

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
fix → diff), `bayaan-brand-remap` (brief), `bayaan-story-edit` (creator/footage-heavy story edits, hooks, Foley SFX & grading).
For Remotion code itself they defer to the official `remotion-best-practices` skill.

## How changes are evaluated

On each pull request, CI runs the base and proposed CLI on the same synthetic media.
It checks saved project files, decoded frames, audio timing and encoded loudness. When the grader
changes, the previous suite also runs against the candidate. For example, the
[roll edit evaluation](https://github.com/saqib40/bayaan/actions/runs/51048239474)
preserved 15 passing cases and added three: preview, timeline and audio.

Run `npm run eval` from a source checkout after `npm ci`. These are scripted checks, not proof
that an agent makes better creative decisions. [Evaluation guide](https://github.com/saqib40/bayaan/blob/main/docs/performance-testing.md) ·
[Paired agent trials](https://github.com/saqib40/bayaan/blob/main/docs/agent-experiments.md)

## Requirements

Node.js 20+ and npm. FFmpeg and ffprobe are bundled as optional dependencies on Windows x64,
macOS and Linux x64/arm64. Use a current system FFmpeg for untrusted media; native Windows
ARM64 needs system tools. Remotion installs inside the project. See [platform notes](https://github.com/saqib40/bayaan/blob/main/docs/installation.md#platforms).

## Documentation

- [Installation](https://github.com/saqib40/bayaan/blob/main/docs/installation.md): npm & source install, Windows/macOS/Linux notes and troubleshooting.
- [Workflow guide](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md): end to end, with a worked example, report reading and the repair loop.
- [CLI reference](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md): every command, option, output and exit code.
- [Licensing](https://github.com/saqib40/bayaan/blob/main/docs/licensing.md): Bayaan, ffmpeg, Remotion and reference media.
- [Drift calibration](https://github.com/saqib40/bayaan/blob/main/docs/calibration.md): how the `diff` and `check` thresholds were chosen.
- [Performance & evaluation](https://github.com/saqib40/bayaan/blob/main/docs/performance-testing.md): signal calibration, runtime benchmarks and agent evals.
- [Design](https://github.com/saqib40/bayaan/blob/main/docs/design/bayaan-v1-design.md): v1 scope and decisions.
- [Contributing](https://github.com/saqib40/bayaan/blob/main/CONTRIBUTING.md).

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

Optional `bayaan music search` sends the query, not your media, to Openverse. Bayaan has no
telemetry. Your coding agent has its own data settings; check them before sharing media.

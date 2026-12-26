---
name: bayaan-workflow
description: End-to-end Bayaan process for turning a reference video into a brand's own Remotion video - doctor, analyze, style spec, brand brief, scaffold, 1:1 recreation, repair loop, checkpoint commit, then improvisation. Use when starting a reference-inspired video, when deciding what to do next in a bayaan project, or before committing or publishing a render.
---

# Bayaan workflow

Bayaan is a deterministic CLI (no LLM inside). You do the creative work; the CLI measures. Work in
phases and do not start a phase until the previous gate is met.

For Remotion code itself (compositions, `interpolate`, `spring`, fonts, audio, `<OffthreadVideo>`), use
the official `remotion-best-practices` skill. If it is not installed, install it with
`npx skills add remotion-dev/skills`. Do not re-derive Remotion practices here.

## Copyright stance (always)

- The reference is inspiration for pacing, cuts and motion. Copy its structure, never its content.
- Keep reference media local. Never commit the reference video, its frames, contact sheet, zoom output
  or extracted audio (`public/audio/reference.*`). The scaffolded `.gitignore` covers these; check
  `git status` before every commit.
- Never embed reference footage, frames, logos or copy in the composition. The scaffolded reference audio
  is a timing guide only; replace it with licensed brand music before any render leaves your machine.
- The final video uses the brand's own assets, fonts, copy and music.

## Phases and gates

| # | Phase | Do | Gate to move on |
|---|---|---|---|
| 1 | Doctor | `bayaan doctor` | ffmpeg/ffprobe found (exit 0). Exit 2 = missing dependency: fix it first. |
| 2 | Analyze | `bayaan analyze <video> --name <name>` (see fps below) | `.bayaan/reference/<name>/` has frames, scenes, beats, palette, contact sheet |
| 3 | Study + style spec | Follow the `bayaan-analyze` skill; zoom into anything you cannot describe | `.bayaan/style-spec.md` written, every scene described |
| 4 | Brand brief | Follow the `bayaan-brand-remap` skill | `.bayaan/brief.md` maps every reference scene to brand content; open items marked, nothing invented |
| 5 | Scaffold | `bayaan new <dir> --from-ref <name>`, then `npm install` in `<dir>` | `npm run typecheck` passes; Studio opens |
| 6 | Recreate 1:1 | Build scene by scene (below) | Every scene implemented; render length equals reference length |
| 7 | Repair loop | Follow the `bayaan-repair-loop` skill | `bayaan check` exits 0 (footage-heavy: see below) |
| 8 | Checkpoint | Commit the 1:1 recreation | Clean commit, no reference media staged |
| 9 | Improvise | Apply the brief's creative changes on top of the checkpoint | Brief deliverables met |

### Multi-POV, fast-iteration & QA commands

- **Raw multi-track prep:** `bayaan tracks <files...>` profiles silent/duplicate/distinct audio streams; `bayaan sync --master <file> <targets...>` computes offsets onto the master clock; `bayaan inspect <video> --fast-seek --step 120` scans multi-hour footage quickly.
- **Audio & transcripts:** `bayaan transcribe <input> --word-timestamps` extracts compact searchable `.json`/`.md` transcripts with word-level timing (use transcripts for long-file search, exact timestamps, sync anchors, and caption QA; use native audio reading only on short 5–30 s clips for tone, delivery, and music feel).
- **Multi-ref benchmarking & original story edits:** `bayaan compare` summarizes cuts, avg shot length, BPM, silences, and palette across analyzed references; `bayaan new <dir> --blank` scaffolds an original edit (follow the `bayaan-story-edit` skill for creator hooks, Grandma Test, visual depth, real Foley SFX, and filmic grading).
- **Hybrid compositing, beat-snapping, subject matting & NLE export:** For footage-heavy 4K cuts, render alpha-channel graphics with `bayaan render-overlay --out out/hud.mov` (if headless Chromium needs a custom binary or Linux libs, check `bayaan doctor` and set `BAYAAN_BROWSER_EXECUTABLE` or `--browser-executable <path>`). Extract beat maps from any local music/video with `bayaan beats <media> --out .bayaan/beats.json`, then pass the same `--snap-beats .bayaan/beats.json` to both `bayaan audio build --edit .bayaan/edit.json --snap-beats .bayaan/beats.json` and `bayaan composite --out out/video.mp4 --snap-beats .bayaan/beats.json` (add `--loudnorm -14` for footage-first dialogue normalization). For text-behind-subject depth, run `bayaan cutout <input> --out out/matte.mp4 --backend rvm --json` (or `BAYAAN_MATTE_CMD` / chroma / luma) to get both the grayscale luma matte and multi-frame `subjectBbox` placement hints (`suggestedBlenderYOffset`, `suggestedScale`, `suggestedTracking`, `safeZone`); `overlay.matte` works natively on both `--engine ffmpeg` and `--engine melt` with exact integer frame parity. Export one-way NLE timelines via `bayaan export otio --out out/timeline.otio --bake-mattes` (pre-bakes ProRes 4444 alpha `.mov` for Resolve/Premiere/FCP/Kdenlive) or `bayaan export mlt` (native MLT matte tractors).
- **Tier 3 Blender 3D VFX & filmic compositor (optional):** When `bayaan doctor` reports Blender 4.2+/5.x (or `BAYAAN_BLENDER` is configured), run `bayaan vfx presets --json` and `bayaan vfx render` with `--draft --cache` while iterating (drop `--draft` for final). Use `--preset title-3d --material light` (or `emissive` for optical Fog Glow; `.mov` auto-enables ProRes 4444 alpha unless `--no-transparent`), `--preset device-stage --framing hero --lighting studio` (`hero`/`macro`/`wide`, `dark`/`studio`/`bright`), or `--preset filmic-grade --exposure 0.25 --bloom 0.4 --cache` (or `--blend`/`--script`, synced via `--scene-id`).
- **Capability-based engine routing:** Run `bayaan route --json` (or `bayaan route <intent> --json` for `motion-graphics`, `footage-edit`, `text-behind-subject`, `hero-3d`, `filmic-finish`, or `nle-handoff`) to pick the highest-fidelity locally installed tier and graceful fallback automatically before starting a render.
- **Pre-render gate, grading & fast polish:** run `bayaan audit` before full renders to catch missing assets, EOF overflows, duplicate clips, overlapping unmuted audio, and Remotion version drift. Use `bayaan grade` for 3D `.cube` LUT, vignette, and luma grain passes, `bayaan remux-audio` for audio-only tweaks, and `bayaan patch` for single frame-range edits.

### Score an edit without hard-coded timestamps

1. Start with approved local music and Foley/SFX. Only if asked to search online, use
   `bayaan music search "piano" --json` or `bayaan sfx search "whoosh" --json`
   (Openverse metadata only). Verify rights at the source. Never invent credits or reuse reference audio.
2. Run `bayaan audio profile work/music/theme.wav --window 5 --json` to pick section offsets, and
   `bayaan beats work/music/theme.wav --out .bayaan/beats.json --json` when beat-snapping an `edit.json` cut.
   Listen around cuts and save `.bayaan/audio.json`, substituting real IDs
   (use real WAV/FLAC sample cues via `src` for Foley/SFX, or built-in synth hits):

```json
{
  "music": {"src": "work/music/theme.wav", "sections": [{"act": "scene01", "fadeOut": 0.1}]},
  "sfx": [{"type": "sub_hit", "at": "scene01.start", "gain": 0.4}],
  "master": {"targetLufs": -14, "truePeakDb": -1.2}
}
```

3. Add `music.license` with verified `title`, `artist`, `sourceUrl`, `license` and `creditLine`.
   Map other scenes by ID; gaps are silent. For voice stems aligned to frame zero under `public/audio/`,
   add `"ducking": {"under": ["vo_*"], "amountDb": -6}`. This includes the voices in the mix.
4. Run `bayaan audio build --json` when the recipe or sources change (or
   `bayaan audio build --edit .bayaan/edit.json --snap-beats .bayaan/beats.json --json` for footage-first
   `edit.json` cuts so music/SFX cues lock to the exact same snapped cuts — including dissolves — as
   `bayaan composite --snap-beats`). Ripple and roll edits rebuild Remotion audio automatically. Check `warnings`, `measured` and
   `.bayaan/CREDITS.md`. Replace the timing guide with `<Audio src={staticFile("audio/mix.wav")} />`;
   remove duplicate voices and stems. Run `bayaan audit --json` and resolve license warnings.
5. If only audio changed, use `bayaan remux-audio --video out/video.mp4 --audio public/audio/mix.wav --out out/final.mp4 --loudnorm -14 --true-peak -1 --json`.
   This replaces **all** audio. Check the encoded measurements and listen for masking.

### Choosing analyze fps

- `--fps 4` (default): overview for most ads; enough to read layout, type and scene content.
- `--fps 8` to `--fps 12`: fast-cut edits (cuts under ~0.5 s apart, kinetic type on every beat).
- Never try to read fine motion from analyze frames: that is what `bayaan zoom` (30 fps) is for.
- If `scenes.json` misses obvious cuts, re-run with a lower `--scene-threshold` (e.g. 0.2); if a
  continuous zoom or flash shows up as many cuts, raise it (e.g. 0.4).

## Recreating 1:1 (phase 6)

- `src/timeline.ts` is the single source of timing truth: per scene `from`, `durationInFrames` and the
  reference `refRange` (seconds), plus `beats` in frames. Scenes read timing through props.
- Never hard-code composition frame numbers inside scene components. Timing inside a scene is relative to
  the scene start; anything shared across scenes or synced to a beat lives in `timeline.ts`.
- `refRange` is the reference truth: do not edit it to make a diff pass. For a duration change,
  preview `bayaan timeline retime --scene scene01 --frames 105 --dry-run --json` using the actual
  scene ID and **new total scene length**. Check `changes`, `newDuration`, `removedBeats` and
  `warnings`. If later cuts should all move, rerun without `--dry-run`.
- If only one cut should move, preview `bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json`
  instead. Use absolute current and target cut frames at project FPS. Check both IDs and confirm
  `newDuration` equals `oldDuration`, then rerun without `--dry-run`. Beats and later cuts stay fixed.
- Both commands rebuild linked audio from `.bayaan/audio.json` (or pass `--config`).
  Keep any `ducking.sourceDurations` changes with the timeline. Recheck dialogue, captions, hard-coded
  offsets and source lengths around the cut. Run `bayaan audit --json` and re-render the changed video.
- Work in reference order, one scene at a time. Each `src/scenes/SceneNN.tsx` stub names its reference
  range and frames; open those frames, zoom if motion is unclear, implement, then
  `bayaan diff --from <start> --to <end>` on that scene before moving on.
- Fonts, palette and easing go in `src/theme.ts` so the video reads as one system.
- Use brand assets from the brief where the reference has content (product shots, logo, copy). Use a
  clearly marked placeholder when an asset is missing; do not borrow the reference's.

## Footage-heavy references

Recreations built on different footage (photos, continuous zooms, grain, colour vs black and white) have a
higher drift baseline (about 0.15 to 0.35 per window) than motion-graphics recreations (under 0.15). There,
`bayaan check` may exit 3 or barely pass even when timing is right. Use the ranking, not the exit code:
fix windows whose hints name cuts or motion, and stop when the remaining drift is luma, palette or SSIM
only. Details: `bayaan-repair-loop`.

## Checkpoint commit (phase 8)

Commit the matched 1:1 recreation before any improvisation so you can always diff back to it:

```bash
git status            # no reference video, frames, zoom/diff output or public/audio/reference.*
git add src package.json package-lock.json tsconfig.json remotion.config.ts README.md .gitignore \
  .bayaan/style-spec.md .bayaan/brief.md \
  .bayaan/reference/<name>/meta.json .bayaan/reference/<name>/scenes.json \
  .bayaan/reference/<name>/beats.json .bayaan/reference/<name>/palette.json
git commit -m "checkpoint: <name> 1:1 recreation before improvisation"
```

Commit `.bayaan/style-spec.md`, `.bayaan/brief.md` and the small reference JSON files (`meta.json`,
`scenes.json`, `beats.json`, `palette.json`) with it. Adding explicit paths keeps reference media, renders
and `.env` files out of the checkpoint even when `.gitignore` is incomplete.

## Improvising (phase 9)

- Branch from the checkpoint. Apply the brief: brand copy, assets, music, extra scenes, cutdowns.
- Use `bayaan inspect <video> --fps 1` to generate a visual contact sheet of candidate footage or rendered Phase 9 videos and inspect `motion.deadRanges`, `motion.activeRange`, `edgeSeams` (baked borders/seams), audio loudness (`ebur128`), and cut-to-audio sync without hand-rolling `ffmpeg` commands.
- Check source clip duration >= `sceneDuration / playbackRate` before trimming `<OffthreadVideo>` so shots do not freeze past EOF.
- While the timeline stays 1:1 you can keep running `bayaan check` to catch accidental timing drift. Once
  you change timing on purpose, `check` no longer applies to those ranges (v1 diffs are 1:1 only).
- Before publishing, re-read the copyright stance above and the brief's accuracy guardrails.

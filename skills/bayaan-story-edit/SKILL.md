---
name: bayaan-story-edit
description: Creator and footage-heavy story editing workflow for original videos, YouTube intros, vlogs, gameplay and multi-POV edits - hook clarity, Grandma Test brief gate, word-timed captions, real Foley SFX, filmic grading and dead-hold trimming. Use when editing original footage with bayaan new --blank instead of a 1:1 brand-ad reference recreation.
---

# Bayaan story-edit workflow

Use this skill for **footage-heavy and creator story edits** (YouTube intros, auditions, gameplay, vlogs,
podcasts, documentaries) where pacing, hook clarity, sound craft and organic visual depth matter more than
recreating a single brand ad frame-by-frame.

## Phase 1 — Prep & transcript with word timestamps

1. Profile raw multi-track media with `bayaan tracks <files...>` to check native resolution and FPS (match
   your composition `--fps` to the primary source footage to avoid frame-duplication judder), and align
   cameras/mics onto one master clock with `bayaan sync --master <file> <targets...>`.
2. Scan long raw footage quickly with `bayaan inspect <video> --fast-seek --step 120` to find visual peaks
   before cutting.
3. Extract searchable word-level transcripts with `bayaan transcribe <input> --word-timestamps` (and
   `bayaan transcribe --merge .bayaan/sync/offsets.json` for multi-POV shoots). Word timestamps drive tight
   reaction cuts, J/L cuts, punch-ins, and kinetic word-highlighted captions without guesswork.

## Phase 2 — Hook & Grandma Test gate (before writing TSX)

Before scaffolding or cutting, write `.bayaan/brief.md` answering three mandatory gates:

1. **0–5 second cold-open hook:** Start on voice, motion or peak stakes within the first 2 seconds. Never
   open with a silent establishing shot or a slow logo fade.
2. **The Grandma Test:** Could a viewer who has never seen this channel explain *who* is on screen, *what*
   the challenge/stakes are, and *why* it matters by second 15 without reading walls of text?
3. **Visual rhythm & J/L-cut budget:** Every 3–5 seconds must earn its cut with a visual change (shot switch,
   1.08–1.18x punch-in on emphasis, map/scoreboard/diagram beat, or B-roll reaction). Use **L-cuts** (carry
   speaker audio 0.3–0.8s over incoming B-roll) and **J-cuts** (lead incoming voice 0.2–0.5s before the visual
   cut) to eliminate jarring silent gaps.

## Phase 3 — Visual craft (avoid the flat CSS template trap)

- **Never default to full-screen dimmed scrims** (`rgba(0,0,0,0.5)`) with centered bullet cards pasted over
  live footage. Keep footage bright and readable; anchor kinetic captions or compact HUD callouts cleanly in
  title-safe margins (**16:9:** >= 5% side / 8% bottom margin; **9:16 Shorts/Reels:** keep critical text
  above the bottom 20% and right 15% platform UI overlay zones) with crisp text shadow or subtle local backing.
- **Show stakes visually instead of writing rules:** Replace multi-line rule slides with visual scoreboards,
  player count badges, directional diagrams, or word-highlighted captions synced to `words[]` from
  `bayaan transcribe --word-timestamps`.
- **Keep cutdowns crisp:** Scaffold with `bayaan new <dir> --blank --fps <source-fps> --width 1920 --height 1080`
  and drive all timing through `src/timeline.ts` so `bayaan timeline retime` and `bayaan timeline roll` keep
  audio and visuals locked.

## Phase 4 — Real Foley/SFX, profiled music & mastering (never synthetic beds)

- Never synthesize fake background music with Python/NumPy oscillators. Source real local music or discover
  CC0/CC-BY tracks via `bayaan music search "cinematic" --json` and Foley/SFX via
  `bayaan sfx search "whoosh" --json` (use 1–2 broad keywords on Openverse).
- Profile candidate music tracks with `bayaan audio profile <music> --json` to pick real drops, builds, and
  breakdown `srcStart` timestamps, and run `bayaan beats <music> --out .bayaan/beats.json --json` to extract a
  standalone beat map for beat-snapped `edit.json` cuts (works on any local audio or video file).
- Prefer real WAV/FLAC sample cues (`src`) with subtle stereo panning (`pan`) and verified `license` metadata
  in `.bayaan/audio.json`, plus `ducking` under dialogue stems:

```json
{
  "sfx": [
    {
      "src": "public/audio/sfx/whoosh.wav",
      "at": "scene02.start",
      "offsetS": -0.1,
      "durationS": 0.45,
      "fadeOutS": 0.08,
      "gain": 0.8,
      "pan": -0.2,
      "license": {
        "title": "Air Whoosh",
        "artist": "Example Foley",
        "sourceUrl": "https://freesound.org/s/12345",
        "license": "CC0 1.0",
        "creditLine": "Air Whoosh by Example Foley (CC0)"
      }
    }
  ],
  "ducking": { "under": ["vo_*"], "amountDb": -8, "lowpassHz": 3000 },
  "master": { "targetLufs": -14, "truePeakDb": -1.2 }
}
```

- Build the mastered stems (`public/audio/mix.wav`) with `bayaan audio build --json` (or for footage-first
  `.bayaan/edit.json` cuts, run `bayaan audio build --edit .bayaan/edit.json --snap-beats .bayaan/beats.json --json`
  using the exact same `beats.json` you pass to `bayaan composite --snap-beats` so SFX and score cues stay locked
  across both hard cuts and dissolves), which updates `.bayaan/audio-licenses.json` and `.bayaan/CREDITS.md`.

## Phase 5 — Pre-render audit, multi-engine craft & ruthless trim QA

1. **Route, doctor & audit BEFORE rendering:** Run `bayaan doctor --json` (checks FFmpeg, MLT, RVM, Blender,
   and headless Chromium plus Linux `ldd` shared libraries — set `BAYAAN_BROWSER_EXECUTABLE` or pass
   `--browser-executable <path>` to `bayaan render-overlay` if using a custom browser binary). Run
   `bayaan route --json` to pick the highest-fidelity local tier, then `bayaan audit --json` to catch missing
   assets, EOF overflows, overlapping unmuted clips, or missing licenses before paying full render time.
2. **Hybrid compositing, beat-snapping & dialogue normalization (4K / footage-heavy edits):** Render only
   transparent Remotion HUD/captions via `bayaan render-overlay --out out/hud.mov --codec prores --json`,
   author `.bayaan/edit.json` (clips and video overlays also support `speed` and `loop` to stretch/loop short
   3D or ambient shots), and composite natively with
   `bayaan composite --out out/video.mp4 --snap-beats .bayaan/beats.json --loudnorm -14 --json`
   (or `--engine melt`; both engines share exact integer frame parity and native `overlay.matte` support, and
   `--loudnorm -14` normalizes footage-first dialogue directly without a separate audio master pass).
3. **Text-behind-subject recipe (auto-placed 3D or 2D depth):**
   - Extract the matte + 3-frame median `subjectBbox`:
     `bayaan cutout media/speaker.mp4 --out out/speaker-matte.mp4 --backend rvm --json` (or `BAYAAN_MATTE_CMD` /
     `--backend chroma --key-color green` / `--backend luma`).
   - Plug `subjectBbox.suggestedBlenderYOffset`, `suggestedScale`, and `suggestedTracking` directly into Blender
     3D typography (`.mov` auto-enables ProRes 4444 alpha; add `--no-transparent` only for opaque `.mov`):
     `bayaan vfx render --preset title-3d --text "LAUNCH" --material light --y-offset 0.45 --scale 1.05 --tracking 1.2 --draft --cache --out out/title3d.mov --json`
     (use `--material emissive` for optical Fog Glow bloom; drop `--draft` for final quality).
   - Layer `[base clip] → [title/HUD overlay] → [speaker clip with fit: "cover" and matte: { src: "out/speaker-matte.mp4" }]`
     in `.bayaan/edit.json` and composite with either `--engine ffmpeg` or `--engine melt` (native MLT matte parity).
   - Hand off to DaVinci Resolve / Premiere / FCP / Kdenlive with
     `bayaan export otio --out out/timeline.otio --bake-mattes --json` (pre-bakes ProRes 4444 alpha `.mov` clips
     so NLEs open with zero matte warnings) or `bayaan export mlt --out out/project.kdenlive --json` (native MLT mattes).
4. **3D product hero & AgX filmic finish (when Blender 4.2+/5.x is available):**
   - Render studio product shots with fast cached drafts:
     `bayaan vfx render --preset device-stage --framing hero --lighting studio --texture media/screen.png --draft --cache --out out/device.mp4 --json`
     (`--framing`: `hero`, `macro`, `wide`; `--lighting`: `studio`, `dark`, `bright`; `--render-engine cycles` or `eevee`).
   - Finish with 32-bit float AgX exposure, Fog Glow bloom, and dispersion:
     `bayaan vfx render --preset filmic-grade --input out/video.mp4 --exposure 0.25 --bloom 0.4 --cache --out out/filmic.mp4 --json`
     (re-run without `--draft` for final delivery; `--transparent` is not supported with `filmic-grade`).
5. Render / remux final AAC loudness if needed (`bayaan remux-audio --video out/video.mp4 --out out/master.mp4 --loudnorm -14 --true-peak -1.0`),
   and verify burned-in caption sync with `bayaan audit --check-captions out/master.mp4 --json`.
6. Apply a cohesive FFmpeg finish pass with `bayaan grade` when not using `filmic-grade`:
   - **Pre-composite grading:** Grade raw camera clips first when you want crisp UI graphics or subtitles untinted.
   - **Post-composite finish:** Run `bayaan grade out/master.mp4 --out out/graded.mp4 --grain 3 --vignette 0.25 --contrast 1.04`
     (or `--lut looks/film.cube --intensity 0.75` for a 3D `.cube` LUT).
7. Run `bayaan inspect out/graded.mp4 --fps 1 --json` and inspect `editorial`, `audio.loudness`, and `warnings`:
   - Fix any **weak hook / leading silence** warning by trimming dead lead-in frames.
   - Fix any **trailing silent hold** or **frozen/static segment** warning by cutting cleanly on the last
     spoken beat or impact instead of lingering on an empty frame.
   - Verify loudness stays near `-14 LUFS` with true peak `<= -1.0 dBFS`.

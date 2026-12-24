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
  breakdown `srcStart` timestamps before editing `.bayaan/audio.json`.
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

- Build the mastered stems (`public/audio/mix.wav`) with `bayaan audio build --json`, which updates
  `.bayaan/audio-licenses.json` and `.bayaan/CREDITS.md` automatically.

## Phase 5 — Pre-render audit, filmic grade & ruthless trim QA

1. **Route & audit BEFORE rendering:** Run `bayaan route --json` (or `bayaan route <intent> --json`) to pick the
   highest-fidelity locally available tier (Remotion/FFmpeg, MLT, RVM/chroma matting, or Blender VFX) with automatic
   fallbacks, then run `bayaan audit --json` to catch missing assets, EOF overflows, overlapping
   unmuted clips, or missing music/SFX licenses before paying full render time.
2. **Hybrid compositing, subject matting & NLE handoff (for 4K / footage-heavy edits):** Instead of pushing
   heavy raw 4K camera footage through Chromium, render only your transparent HUD / captions with
   `bayaan render-overlay --out out/hud.mov --codec prores --json`, author `.bayaan/edit.json` referencing
   your `src/timeline.ts` scene IDs, and composite natively via `bayaan composite --out out/video.mp4 --json`
   (or `--engine melt` when MLT is installed). For **text-behind-subject depth** (sandwich compositing),
   extract a universal grayscale luma matte with `bayaan cutout media/speaker.mp4 --out out/speaker-matte.mp4`
   (using RVM ONNX via `BAYAAN_RVM_MODEL`, `BAYAAN_MATTE_CMD`, `--backend chroma --key-color green`, or
   `--backend luma`), then layer `[base clip] → [title/HUD overlay] → [speaker clip with fit: "cover" and matte: { src: "out/speaker-matte.mp4" }]`
   in `.bayaan/edit.json` (note: `overlay.matte` uses FFmpeg `--engine auto`/`ffmpeg`; for `--engine melt`
   or DaVinci Resolve / Kdenlive `.otio`/`.kdenlive` exports, pass `--fg-out out/speaker-fg.mov` to
   `bayaan cutout` and reference that alpha `.mov` directly). Hand off to DaVinci Resolve or Kdenlive anytime
   with `bayaan export otio --out out/timeline.otio` or `bayaan export mlt --out out/project.kdenlive`.
   When Blender 4.2+/5.x is installed (`bayaan doctor --json` or `bayaan vfx presets --json` shows
   `blender.found: true`, or set `BAYAAN_BLENDER`), render genuine 3D hero shots or transparent 3D overlays
   synced to your timeline with
   `bayaan vfx render --preset title-3d --scene-id scene01 --transparent --out out/title3d.mov`
   (or `--preset device-stage --texture media/screen.png`, or 32-bit AgX bloom/dispersion via
   `--preset filmic-grade --input out/video.mp4 --out out/filmic.mp4` — note `--transparent` requires
   `.mov` or `.webm` and is not supported with `filmic-grade`) and layer them directly in `.bayaan/edit.json`.
3. Render your edit (and remux/verify AAC loudness with `bayaan remux-audio --video out/video.mp4 --out out/master.mp4 --loudnorm -14 --true-peak -1.0`
   when delivering final audio). If the render has burned-in captions, verify caption sync post-render with
   `bayaan audit --check-captions out/master.mp4 --json`.
4. Apply a cohesive finish pass with `bayaan grade`:
   - **Pre-composite grading:** When you need raw camera clips graded *without* tinting crisp UI graphics or
     subtitles, grade the source clips first before importing them into Remotion or `.bayaan/edit.json`.
   - **Post-composite finish:** For a unified filmic look across the final cut, run
     `bayaan grade out/master.mp4 --out out/graded.mp4 --grain 3 --vignette 0.25 --contrast 1.04` (or pass
     `--lut looks/film.cube --intensity 0.75` for a 3D `.cube` LUT).
5. Run `bayaan inspect out/graded.mp4 --fps 1 --json` and inspect `editorial`, `audio.loudness`, and `warnings`:
   - Fix any **weak hook / leading silence** warning by trimming dead lead-in frames.
   - Fix any **trailing silent hold** or **frozen/static segment** warning by cutting cleanly on the last
     spoken beat or impact instead of lingering on an empty frame.
   - Verify loudness stays near `-14 LUFS` with true peak `<= -1.0 dBFS`.

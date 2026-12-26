---
"bayaan": minor
---

Add the multi-engine video production pipeline (Phases 1–8):

- **Edit graph & multi-engine compositing (`bayaan edit`, `bayaan render-overlay`, `bayaan composite`, `bayaan export`)**: Author declarative `edit.json` timelines with speed/loop, transitions, audio tracks, beat-snapped cuts (`--snap-beats`), exact integer frame parity across FFmpeg and MLT (`melt`), BT.709 color tagging, `--loudnorm` loudness mastering with exact duration lock, native MLT `overlay.matte` alpha-matte compositing, and OpenTimelineIO (`.otio`, including `--bake-mattes`) + MLT XML export.
- **Subject matting & text-behind-subject (`bayaan cutout`)**: Local Robust Video Matting (RVM ONNX) and `BAYAAN_MATTE_CMD` hook with 3-frame median `subjectBbox` (`centerX`, `suggestedScale`, `suggestedTracking`, `safeZone`) and sandwich compositing.
- **Headless Blender 4.x/5.x 3D VFX (`bayaan vfx`)**: Procedural `title-3d` (with emissive Fog Glow + clean `A=0` alpha halo clamp, metallic reflection cards, `--tracking`, auto-transparent `.mov`), `device-stage` (studio hero/macro/wide camera & rim lighting), `filmic-grade` (32-bit filmic compositor with `--exposure`), Cycles GPU auto-detection + headless EEVEE fallback, and deterministic content-addressed VFX caching.
- **Audio, pacing & capability routing (`bayaan beats`, `bayaan audio build --edit`, `bayaan grade`, `bayaan route`)**: Standalone beat detection on audio/video, footage-first `audio build --edit --snap-beats`, sample SFX & word-level STT timestamps, FFmpeg color grading, pacing QC, capability-based engine routing, and `bayaan doctor` checks for headless browsers (`--browser-executable` / `BAYAAN_BROWSER_EXECUTABLE` + Linux `ldd` shared libraries), MLT, Blender, and ONNX runtime.
- **Skills & docs**: Add `bayaan-story-edit` skill and sync `bayaan-workflow` and `docs/cli-reference.md` across all multi-engine workflows.

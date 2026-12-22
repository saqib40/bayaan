---
name: bayaan-repair-loop
description: The Bayaan repair loop for a 1:1 Remotion recreation - run `bayaan check`, take the worst window, `bayaan zoom` the reference over it, find the concrete mismatch, fix it in timeline.ts or the scene, verify with `bayaan diff` on that range, and repeat until under threshold. Use whenever a render drifts from its reference, when check or diff exits 3, or when deciding whether a recreation is done.
---

# Repair loop

Measure, look, fix one thing, re-measure. The CLI tells you where and roughly what; zoomed frames tell you
exactly what. Run commands from the Remotion project root (the one `bayaan new` created). Without
`--render`, `check` and `diff` render from the project themselves (needs `npm install`).

## The loop

1. **Check the whole video:** `bayaan check`. Exit 0 = every 2 s window is under 0.35; exit 3 = drift.
   Read `.bayaan/diffs/check/report.md`: worst windows ranked, hints, and ready-made `next:` commands.
2. **Take the worst window only.** Note its range, main component and hints.
3. **Zoom the reference over it:** run the `next:` zoom command from the report, or
   `bayaan zoom <reference video> --from <s> --to <s> --fps 30`. Look at `motion-sheet.jpg`,
   `diff-strip.jpg`, the frames and the `energy` curve in `meta.json`.
4. **Look at the render over the same range:** `bayaan diff --from <s> --to <s>` writes side-by-side
   `grid-NN.jpg` images (reference left, render right) to `.bayaan/diffs/<from>-<to>@<fps>/`. For a
   frame-accurate look at your own render, `bayaan render-range --from <s> --to <s> --fps 30` writes frames
   with the same timestamp names as the zoom frames, so you can compare them file by file.
5. **Name one concrete mismatch** before touching code, for example: "cut at 6.87 s is 0.40 s late",
   "headline settles in 4 frames in the reference, 12 in mine", "reference holds still 6.1-6.9 s, mine
   keeps drifting", "missing flash frame at 4.47 s".
6. **Fix it at the source:**
   - if one cut is late or early and the next is correct, use the `next:` roll preview if present.
     For a 3.40 s cut that should be at 3.00 s at 30 fps:
     `bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json`. Round render and reference
     seconds separately at **project FPS**, not the check sampling rate. Verify `scene`, `nextScene`,
     unchanged total and audio warnings. Repeat without `--dry-run` to apply. If the current cut is
     absent, recheck the render and timeline; do not guess a nearby boundary;
   - if every later cut should shift together, preview `bayaan timeline retime --scene scene01 --frames 105 --dry-run --json`
     with the right ID and new absolute duration. Check total length, removed beats and audio warnings,
     then repeat without `--dry-run`. Both commands rebuild linked audio automatically;
   - animation timing, duration or easing: the scene component, with timing relative to the scene start
     and shared easings in `src/theme.ts`;
   - missing or extra element, cut or transition: add or remove it in the scene and the timeline.
7. **Verify the range:** regenerate any saved `--render` first, then `bayaan diff --from <s> --to <s>` (exit 0 = under 0.3). Still drifting: back to
   step 3 with the new report. Under threshold: back to step 1 for the next window.

## Rules

- Never guess without zooming. A hint says where and what kind; only the frames say what to change.
- Fix timing in `src/timeline.ts`, never with ad hoc frame offsets inside scenes. Never edit `refRange`:
  it is the reference truth.
- One range at a time. Do not batch fixes across windows; a ripple edit early in the video moves every later
  cut, so re-run `bayaan check` after each range is fixed.
- Fix cut timing before motion: a late cut can look like a motion mismatch.
- Render length must equal the reference duration; the report's notes say when it does not.
- Keep the same `--fps` when re-running a diff so the output folder and numbers stay comparable.

## Reading reports

`report.md` starts with a verdict (**OK** or **DRIFT**), then the score table, worst sub-windows, hints,
cut table, side-by-side images and next commands. Field meanings and typical fixes:
`references/report-fields.md`. Drift score = 0.4 cuts + 0.4 motion + 0.1 luma + 0.05 palette + 0.05 SSIM.

## When to stop

- **Motion-graphics recreations:** stop when `bayaan check` exits 0. Matched recreations sit under ~0.15
  per window.
- **Footage-heavy recreations** (different photos or footage, continuous zooms, colour vs black and white):
  the baseline is 0.15 to 0.35 per window and `check` can exit 3 with correct timing. Use the ranking: keep
  fixing while the worst windows show cut hints or motion hints, and stop when the cuts table is all
  matched within ~0.04 s and what remains is luma, palette or SSIM (content differences you made on
  purpose). For a stricter local gate, run `bayaan diff --from <s> --to <s> --threshold <score>` with a
  threshold just above that range's clean baseline.
- **Stuck:** if three fixes on one range do not lower its score, zoom a shorter range at a higher `--fps`,
  re-read the motion, and if still stuck record it as an open question and move on to the next window.

When the loop is done, return to `bayaan-workflow` and commit the 1:1 checkpoint before improvising.

# Reading `bayaan diff` and `bayaan check` reports

Both commands write `report.md` (for you) and `metrics.json` (same data, machine-readable).
`diff` writes to `.bayaan/diffs/<from>-<to>@<fps>/`, `check` to `.bayaan/diffs/check/`.
Every component score is 0 (identical structure) to 1.

## Header

| Field | Meaning |
|---|---|
| Verdict | **OK** (at or under `--threshold`) or **DRIFT** (above it; exit code 3) with the biggest contributor and top issue |
| `reference`, `render` | The two videos compared |
| `note:` | Length mismatch ("Render is 15.211s long, reference 15.322s") or truncated comparison. Fix the composition length first. |

## Components

| Component (weight) | Detail fields | What a high score usually means | Typical fix |
|---|---|---|---|
| cuts (0.4) | matched, missing, extra, max offset | Scene boundaries are late/early, a cut is missing, or an extra cut exists | `durationInFrames` in `timeline.ts`; add or merge scenes |
| motion (0.4) | energy ref vs render, mean abs Δ, correlation | Something moves when it should hold (or the reverse), or an animation runs too fast/slow | Animation duration, easing, start offset; remove jitter |
| luma (0.1) | level correlation, change correlation, mean ref vs render | Brightness changes (flashes, fades, dark/light scenes) do not line up | Fade timing, flash frames, background swaps |
| palette (0.05) | colour-change correlation, mean dominant-colour distance | Colour changes happen at different times | Background colour swap timing |
| ssim (0.05) | mean SSIM, min | Pixel similarity; always high on footage or rebranded content | Usually nothing: content differs on purpose |

Correlation near 1 = curves rise and fall together; near 0 or negative = rhythm differs.

## Worst sub-windows (diff) / worst windows (check)

Ranked table: rank, range, score (⚠ = over threshold), per-component scores and the main issue.
In `check`, each listed window also has hints and `next:` lines with a padded zoom command and a diff
command for that window. A third command can preview a roll at a verified scene edge. Previewing
does not edit the timeline. Regenerate any saved render before checking the applied edit.

## Hints

Concrete, numeric, ranked. Examples and what to do:

- "Cut at 6.87s in reference is 0.40s late in render (render cut at 7.27s) - shorten the scene before it by
  0.40s." If later cuts match, use `timeline roll` to move just this cut. Use `timeline retime`
  only when all later cuts should also move.
- "Reference cut at Xs has no matching cut in the render" - a scene is missing or merged; zoom to see it.
- "Render has an extra cut at Xs" - a scene is split or a boundary is in the wrong place.
- "Render has much less motion A-B" - your scene holds still or finishes early; zoom and match duration and easing.
- "Render has much more motion A-B" - extra animation, jitter, or a transition that runs too fast.
- "Render is darker/brighter A-B" - background, overlay opacity or a fade; often fine if the brand palette differs on purpose.

## Cuts table

| Column | Meaning |
|---|---|
| reference / render | Cut times in seconds (— = none) |
| offset | render minus reference: `+` = render late, `-` = render early |
| status | matched, missing (in render) or extra (in render) |

Offsets up to 0.04 s (about one frame at 30 fps) cost nothing; 0.5 s or more counts as fully wrong.

## Side-by-side images

`grid-NN.jpg`: reference left, render right, labelled with the reference timestamp when ffmpeg has
`drawtext`. Open the grids covering the worst sub-window before and after each fix.

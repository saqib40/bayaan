# Example: Nayaab brand launch (motion graphics)

A 60-second, 16:9 typography and motion-graphics brand launch for **Nayaab**, recreated 1:1 from a
reference with Bayaan and then improvised on. Derived from the author's real project (`nayaab-ad-2` in the
`nayaab-ads` repository); trimmed and media-free.

## The reference

**"Livingbridge Brand Launch"**, a 60-second brand identity film credited to the studio
**Buff Motion** for the investment firm Livingbridge. It is not included here and must not be committed:
watch it on the publisher's channels and keep your local copy outside the repository.

In words: a Swiss-style identity reveal on off-white, black and sand fields. A logo lockup wipes in, a
two-part claim builds on red, the logo slides across construction lines, the palette appears as
pill-shaped swatches, then a type specimen. The middle third is philosophy and proof: short sentences split
across cuts, dot grids recoloured by a diagonal wave, a sector ticker over a ribbon of half-circles, colour
quadrants, a circle that expands to become the next background, a dotted world map with pins, a curtain of
big circles, a dot tunnel, and a minimal end card. The first 14 s cut on an exact 2.267 s bar grid.
Full analysis: [`.bayaan/style-spec.md`](.bayaan/style-spec.md).

## The brand

Nayaab is the author's own Bengaluru product for meeting people in person. Everything on screen is
Nayaab's: copy, palette (the reference's Swiss roles plus a sky-blue accent), Inter and Noto Sans Kannada,
and a text-only lockup (Kannada mark + "Nayaab"). Mapping and guardrails:
[`.bayaan/brief.md`](.bayaan/brief.md).

## Commands, in order

```bash
bayaan doctor                                                    # ffmpeg/ffprobe found, exit 0
bayaan analyze ~/refs/livingbridge.mp4 --name livingbridge      # default 4 fps: scenes are ~2.3 s
bayaan analyze ~/refs/livingbridge.mp4 --name lb-weak --fps 1 --scene-threshold 0.2
                                                                 # look for weak cuts on same-colour backgrounds
# write .bayaan/style-spec.md (bayaan-analyze skill) and .bayaan/brief.md (bayaan-brand-remap skill)
bayaan new nayaab-brand-launch --from-ref livingbridge           # 20 scene stubs, 30 fps, 1920x1080
cd nayaab-brand-launch && npm install
# recreate scenes 01-20 against the reference, one at a time
bayaan check                                                     # whole video, 2 s windows
bayaan zoom ~/refs/livingbridge.mp4 --from 23 --to 23.8 --fps 15
bayaan diff --from 22.8 --to 25.2                                # verify one range after each fix
# ... repeat check → zoom → fix → diff until check exits 0 (below)
git add -A && git commit -m "checkpoint: livingbridge 1:1 recreation before improvisation"
# improvise (brief §7): FPS 60, Nayaab wave/ribbon variants, minimal finale, brand music
```

## What the repair loop caught

Numbers are real `bayaan check` runs against the reference (renders at half resolution).

| Render | Verdict | Windows > 0.35 | Worst windows and hints |
|---|---|---|---|
| Source project's checkpoint (built before Bayaan, by eye) | DRIFT | 7 | 23–25 s 0.723: reference cut at 23.20 s missing · 47–49 s 0.513: extra cut at 48.37 s · 40–42 s 0.420: much less motion 41.0–41.75 s |
| This example, ported with the source timing | DRIFT | 7 | 23–25 s 0.692 (missing cut 23.20 s) · 40–42 s 0.428 · 48–50 s 0.402 (much less motion 48.0–48.5 s) · 38–40 s 0.388 |
| After fixes 1–3 | DRIFT | 2 | 38–40 s 0.384 · 32–34 s 0.342; all 18 detected cuts matched at 0.00 s |
| After fix 4 | **OK** | 0 | worst 32–34 s 0.342, 41–43 s 0.324 |

The fixes, each found by zooming the worst window:

1. **23.2 s, missing cut** (zoom 23.0–23.8): in the reference a full 8×8 grid of sand dots is on screen
   from the first frame after the cut, then a wave recolours it. The recreation grew the dots from zero,
   so nothing changed at the cut. Now the grid is there at once (`Scene11`).
2. **40.7–41.5 s, circle expands too early** (zoom 40.8–41.9): the reference circle fills the frame at
   41.5 s; the recreation was already full by 41.0 s and then held still (`Scene16`).
3. **48.0–48.4 s, extra cut / no motion** (zoom 47.8–48.6): the reference curtain of circles slides out
   sideways right before the next line, on the same sand field. The source project shrank the circles a
   second early and then cut; now the rows exit just before the `kannada` mark (`Scene18`).
4. **38–40 s, motion out of phase** (zoom 37.8–40.2): the reference text leaves at ~38.4 s, holds a calm
   beat, then the full stop comes back as a small dot that grows inside rotating rings. Re-timed in
   `Scene16`.

Left as open questions (under threshold): a slow drift in the quadrants (32.5–34 s) and the 25.6 s cut,
which `analyze` only finds at `--scene-threshold 0.2` and which is modelled as a `marks` entry.

## Lessons

- **Weak cuts hide on same-colour backgrounds.** 23.2 s and 25.6 s are black-to-black (scores 0.31, 0.25).
  A second `analyze` pass at a lower threshold finds them; `check` flags them when the recreation does not
  change enough at the cut.
- **A geometric wipe is not a cut.** Where the reference changes background inside an expanding shape,
  a hard cut in the recreation shows up as an "extra cut".
- **Time inside a scene still needs reference truth.** Internal beats live in `timeline.ts` as `marks`
  (reference seconds), so a zoom timestamp maps straight to the value to edit.
- **Do not riff on the reference's copy.** The source line "Fuelled with ಕನ್ನಡ knowledge" swapped a single
  word of the reference's line; it is rewritten here.
- **FPS can change after the checkpoint.** `check` compares by time, so the 60 fps render still diffs
  against the 30 fps reference.

## Project layout

Shaped like `bayaan new` output, with two additions: `marks` + `mark()` in `timeline.ts`, and shared
components in `src/components/`.

```
.bayaan/style-spec.md, brief.md           agent-written spec and brief
.bayaan/reference/livingbridge/*.json     meta, scenes, beats, palette from `bayaan analyze`
src/timeline.ts                           single source of timing truth (FPS 60 after the checkpoint)
src/theme.ts                              palette, scene backgrounds, easings, prog()
src/scenes/Scene01-20.tsx                 one component per reference scene
src/components/                           Lockup, WordRise, Stage
public/                                   empty: see public/README.md
```

`meta.json` points `source` at `livingbridge.mp4`; re-run `bayaan analyze` on your own copy to restore
frames and the contact sheet before using `check`, `diff` or `zoom`.

## Run

```bash
npm install
npm run dev          # Remotion Studio
npm run typecheck
npm run render       # out/nayaab-brand-launch.mp4
```

Remotion is free for individuals and companies of up to three people; larger companies need a Remotion
company license: https://remotion.dev/license

# Style spec: livingbridge

Reference: `.bayaan/reference/livingbridge/` · 60.067 s · 30 fps · 1920x1080 · 16:9
Analyzed at 4 fps (`--scene-threshold 0.3`, plus a 1 fps pass at 0.2 to look for weak cuts); zooms:
23.0–23.8, 40.8–41.9, 47.8–48.6 (all @15 fps)

## 1. Summary

A Swiss-style brand identity launch: flat colour fields, one grotesk typeface, dot grids and circle
geometry. Low energy, very precise: short phrases build word by word, the identity system (logo, palette,
type, pattern) is shown off piece by piece, and every section ends on a hard cut. What makes it work is the
restraint: one idea per screen, generous empty space, motion that settles fast and then holds.

## 2. Pacing and cut rhythm

- Scenes: 20 (0.033 s to 6.834 s, median 2.3 s); one 1-frame flash at 30.100 s
- Music: ~104 bpm by onset estimate; beat period ~0.58 s = 17 frames. The first six cuts sit on an exact
  2.267 s grid (68 frames: 2.8, 5.067, 7.333, 9.633, 11.9, 14.2 s), i.e. one 4-beat bar at ~106 bpm.
- Cuts on detected onsets: 1 of 19. The onset detector is too coarse for this soft track; the cut grid
  (bars) is the real rhythm. Later sections are 1, 2 or 3 bars long (4.533 s, 6.834 s).
- Structure: identity reveal 0–14.2 s (logo, claim, palette, type) · philosophy 14.2–30.1 s (perception,
  history, mosaic, sectors) · proof 30.1–50.6 s (quadrants, experience, map, local knowledge) · resolve
  50.6–60.07 s (tunnel, end card)
- Holds: a text screen holds ~1.5–2 s after it settles; longest hold is the end card 57.13–60.07 s.

## 3. Layout grid

- Safe margins: ~110 px left/right for rail text, ~72 px for specimen blocks.
- Grid: centred single line for claims; a left rail (text at x≈110) for dot-field scenes; 2×2 quadrants
  (960×540) at 30.1–34.7 s; a 725 px left panel at 19.9–21.0 s.
- Recurring layouts: *centred line* (scenes 02, 06, 07, 10, 15, 18) · *object between two text columns*
  (scene 11) · *left rail over dot field* (scenes 11b, 17) · *full-bleed geometry* (12, 14, 18, 19).

## 4. Typography

| Role | Look | Size (% of height) | Case / tracking | Seen at |
|---|---|---|---|---|
| Hero | Geometric grotesk, medium/semibold | 15–17% (wordmark, odometer) | Sentence case, tight (-0.04em) | 5.07, 19.9 s |
| Supporting | Same family, medium | 4–6% | Sentence case, -0.02em | most claims |
| Caption / small | Same family, regular | 1.7–3% | Sentence case | palette meta, tagline |

Text behaviour: 2–5 words per screen; sentences are split across cuts (setup line, cut, punchline);
emphasis is a weight change or one italic word, never colour, except a poppy full stop.

## 5. Colour

- Backgrounds: warm off-white `#eee9e6`, black `#000000`, sand `#cbc3b6` (palette.json scenes 0, 2, 11)
- Foreground / type: black on light, white on black
- Accents: poppy red `#dd3a36` (dots, full stops, one tile in the grid), deep blue `#0404a8` (pattern only)
- Colour changes per scene, never mid-scene except via a geometric wipe (circle expand, quadrant slide).

## 6. Motion vocabulary

| Name | What moves | Duration (s / frames @30) | Easing | Evidence |
|---|---|---|---|---|
| word-rise | Each word fades up ~12 px, 0.14–0.45 s stagger | 0.3 s / 9 | Fast out, long settle (expo-like) | frames 11.9–14.2 s |
| lockup-wipe | Mark slides left while the wordmark wipes in from the left edge | 0.95 s / 28 | In-out | 0.9–1.85 s |
| zoom-settle | Oversized logo slides in, then scales down to rest | 1.4 s / 42 | Expo out | 5.07–7.33 s |
| pop-stretch | Swatch pops from a dot, stretches into a pill; 0.24 s stagger | 0.7 s / 21 | Swiss ease | 7.33–9.63 s |
| shrink-to-dot | A line shrinks to a point that becomes the next grid | 0.43 s / 13 | In-out | 15.75–16.2 s |
| odometer | Large words roll vertically, active row turns dark | 0.95 s / 28 | In-out | 19.9–21.0 s |
| diagonal-wave | Recolour front sweeps a dot grid from top-right to bottom-left | 1.1 s / 33 | In-out | zoom 23.0–23.8 |
| ticker | Line types on while drifting left at constant speed | whole scene | Linear | 27.3–30.1 s |
| quadrant-slide | Four colour blocks slide in from the nearest edge | 0.45 s / 13 | Expo out | 30.13–30.6 s |
| circle-expand | Sand circle rises, then grows past the frame edges | 0.8 s / 24 | In-out | zoom 40.8–41.9 |
| circle-curtain | Rows of big circles slide sideways in opposite directions, then exit | 1.5 s in, 0.35 s out | In-out | zoom 47.8–48.6 |
| dot-tunnel | Rings of dots stream outward from the centre | continuous | Linear | 50.6–55.2 s |
| outward-reveal | Last word lands first, earlier words appear right to left | 0.8 s / 24 | Swiss ease | 55.2–56.0 s |

Global rules: entrances only; exits are hard cuts or geometry wipes. No overshoot except poppy dots. No
motion blur.

## 7. Transitions

| Type | Duration | Where | Notes |
|---|---|---|---|
| Hard cut | 0 | almost every scene | On the bar grid for the first 14 s |
| Flash | 1 frame | 30.100 s | White frame between sections; a real cut, keep it |
| Weak cut | 0 | 23.2 s, 25.6 s | Same black background on both sides: low cut score (0.31, 0.25) |
| Geometry wipe | 0.8–1.5 s | 40.7–41.5 s, 47.8–48.4 s | No cut: the new background arrives inside the shape |

## 8. Camera moves

None: all movement is in the elements. The only "camera" feel is zoom-settle (5.07–7.33 s) and the
dot-tunnel's outward stream (50.6–55.2 s).

## 9. Per-scene table

| Scene | refRange (s) | Layout | Content role | Motion | Transition out | Beat-synced? |
|---|---|---|---|---|---|---|
| scene01 | 0.000-2.800 | centred | logo intro | lockup-wipe | cut | bar |
| scene02 | 2.800-5.067 | centred | claim (new look) | word-rise, grid-hint | cut | bar |
| scene03 | 5.067-7.333 | full-bleed | logo on grid | zoom-settle | cut | bar |
| scene04 | 7.333-9.633 | row | palette | pop-stretch | cut | bar |
| scene05 | 9.633-11.900 | specimen left, weight right | typeface | type-on, weight steps | cut | bar |
| scene06 | 11.900-14.200 | centred | claim | word-rise | cut | bar |
| scene07 | 14.200-18.733 | centred | claim → grid | word-rise, shrink-to-dot, grid pop (16.2 s) | cut | 2 bars |
| scene08 | 18.733-19.900 | right-aligned | punchline | word-rise | cut | no |
| scene09 | 19.900-21.033 | panel + list | history | odometer | cut | no |
| scene10 | 21.033-23.200 | centred | setup line | word-rise, dot drop | weak cut | no |
| scene11 | 23.200-27.267 | object between columns; rail over dots from 25.6 s | proof | diagonal-wave; dot field + eye | cut | no |
| scene12 | 27.267-30.100 | full-bleed | sectors | ticker, shape ribbon | flash | no |
| scene13 | 30.100-30.133 | — | flash | — | cut | no |
| scene14 | 30.133-34.667 | 2×2 | sectors | quadrant-slide, label swap (2.1 s) | cut | no |
| scene15 | 34.667-36.933 | centred | setup line | word-rise | cut | no |
| scene16 | 36.933-43.767 | stacked lines → circle | claim | word-rise, circle-expand; sand line at 41.5 s | cut | no |
| scene17 | 43.767-46.033 | map + left list | locations | pins pop, 0.38 s apart | cut | no |
| scene18 | 46.033-50.600 | full-bleed → centred | local claim | circle-curtain, line at 48.37 s and 49.48 s | cut | no |
| scene19 | 50.600-55.167 | centred over tunnel | scale claim | dot-tunnel; second line at 52.83 s | cut | no |
| scene20 | 55.167-60.067 | centred | sign-off, end card | outward-reveal; lockup at 57.13 s | end | no |

## 10. Audio

One stereo stream (`meta.json`). `beats.json` finds 133 onsets (~104 bpm estimate) spread evenly through
the film, with no long silence; the cuts follow the bar grid rather than individual onsets. The edit, not
a musical drop, carries the structure. Voiceover and sound effects: not assessed from the analysis (see
open questions).

## 11. Open questions

- 25.6 s: a real cut (score 0.25) inside scene11 that the 0.3 threshold misses; modelled as the `dotField`
  mark rather than its own scene. Confirm with `bayaan zoom <video> --from 25.3 --to 25.9`.
- 32.5–34.0 s: the reference keeps a slow drift in the quadrants that the recreation holds still.
- Audio: listen for voiceover or sound effects tied to motion before planning brand audio.

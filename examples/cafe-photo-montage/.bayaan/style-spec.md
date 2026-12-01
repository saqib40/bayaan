# Style spec: let-it-rip

Reference: `.bayaan/reference/let-it-rip/` · 15.322 s · 30 fps · 720x1280 · 9:16
Analyzed at 8 fps (fast cuts: median scene 0.5 s); zooms: 0.8–1.3 @30, 12.9–13.4 @30

## 1. Summary

A fast vertical photo montage on a white "gallery wall": stills and short clips sit as framed rectangles
in the middle of a white frame, intercut with full-width condensed slam words, colour mats, stickers and
one-frame white flashes. Everything is a hard step (no easing, no fades); energy comes from the cut rate
and from sizes jumping between cuts.

## 2. Pacing and cut rhythm

- Scenes: 17 (0.033 s to 3.155 s, median 0.5 s); one-frame white flashes at 0.9, 4.467, 5.8 and 8.7 s
  (only 4.467 s is detected as its own scene)
- Music: ~131 bpm onset estimate; beat period ~0.46 s = 14 frames
- Cuts on detected onsets: 3 of 16 (4.467, 5.8, 11.733 s); the rest are driven by visual logic (a word per
  cut, a size step per beat of the edit)
- Structure: hook 0–1.63 s (photos, slam words) · collage 1.63–3.87 s (photo + stickers) · mats 3.87–4.47 s ·
  memories 4.5–11.73 s (kitchen, note, split-stack, portraits) · end card 11.73–15.32 s
- Holds: typical 0.25–0.5 s; longest hold is the end card (14.0–15.32 s)

## 3. Layout grid

- Safe margins: ~26 px left/right for slam words; photos centred with ≥ 5% white around them
- Grid: everything centred on the vertical axis; stickers stack top / centre / bottom (≈ 5%, 50%, 83% of height)
- Recurring layouts: *framed photo on white* (most scenes) · *slam stack* (0.93–1.63 s) · *photo on colour
  mat* (3.87–4.47 s navy, 7.37–8.7 s orange) · *sticker stack* (1.87–3.47 s)

## 4. Typography

| Role | Look | Size (% of height) | Case / tracking | Seen at |
|---|---|---|---|---|
| Hero | Ultra-condensed grotesk, stretched to the full frame width | ~30% per word | All caps, tight | 0.93–1.63 s |
| Supporting | Heavy geometric sans, two-line lockup (small kicker over big word) | 2% / 6% | All caps; kicker widely tracked | 14.0–15.32 s |
| Caption / small | Handwriting on a framed card | ~2.5% | Sentence case | 6.47–7.37 s |

Text behaviour: one word per cut in the slam stack, three words total; no other on-screen copy except
the note card and the end-card lockup.

## 5. Colour

- Background: white `#fbfbfb` (palette.json weight 0.65 overall)
- Foreground / type: near-black slam words, ink navy end card
- Accents: deep navy mat `#0c1332` (scenes 7–9), orange mat `#f77208` (scene 14)
- Colour only changes with the mats; the photos bring all other colour.

## 6. Motion vocabulary

| Name | What moves | Duration (s / frames) | Easing | Evidence |
|---|---|---|---|---|
| push-in | Photo scales 1.00 → 1.04–1.10 while held | whole shot | Linear | 0–0.87 s, 4.5–5.8 s |
| slam-stack | Next word appears at full size, one word per cut, top to bottom | 0 (hard) | None | zoom 0.8–1.3 |
| snap-expand | Same photo jumps to a much larger frame on a cut | 0 (hard) | None | 1.633 / 1.867 s |
| pop | Sticker appears at 1.08–1.1 scale for one frame, then 1.0 | 1 frame | None | 2.13, 2.27, 2.4 s |
| plaque-climb | A sticker steps 83% → 70% → 50% of height | 0.2 s steps | None | 2.7–3.27 s |
| double-shrink | Photo on a mat appears large, then smaller on the next cut | 0 (hard) | None | 4.0 / 4.233 s |
| receipt-rush | Paper strip scrolls upward over a darkened, blurred photo | 0.6 s | Linear | 5.2–5.8 s |
| split-stack | Two photos appear 4 frames apart, overhanging a colour mat | 0 (hard) | None | 7.5 / 7.63 s |
| wobble | Photo tilts ±1.2° on a sine | 0.9 s | Sine | 10.83–11.73 s |
| step-scale | Object jumps between scales in 1–5 frame steps | 0 (hard) | None | 11.73–12.17 s, 13.13 s |

Global rules: no easing anywhere except the push-ins and the wobble; entrances are cuts; no motion blur.

## 7. Transitions

| Type | Duration | Where | Notes |
|---|---|---|---|
| Hard cut | 0 | everywhere | Rarely on a detected onset |
| White flash | 1 frame | 0.9, 4.467, 5.8, 8.7 s | Before a new section; real cuts, keep them |
| Size step | 0 | 1.633, 4.233, 13.033 s | Same image, different frame size |

## 8. Camera moves

Only push-ins inside the photo frames (scale 1.03–1.10 per shot, linear) and one pan (−12 → +14 px,
4.5–5.8 s). The frame itself never moves.

## 9. Per-scene table

| Scene | refRange (s) | Layout | Content role | Motion | Transition out | Beat-synced? |
|---|---|---|---|---|---|---|
| scene01 | 0.000-1.067 | framed photo on white → slam | hook | push-in ×2, flash at 0.9 s, slam-stack word 1 | cut | onset 0.012 |
| scene02 | 1.067-1.167 | slam stack | hook | slam-stack word 2 | cut | no |
| scene03 | 1.167-1.633 | slam stack | hook | slam-stack word 3 | cut | no |
| scene04 | 1.633-1.867 | small portrait photo | collage | hold | size step | no |
| scene05 | 1.867-2.700 | large photo + stickers | collage | snap-expand, pop ×3 | cut | no |
| scene06 | 2.700-3.867 | stickers on white → photo | collage | plaque-climb, photo opens at 3.47 s | cut | no |
| scene07 | 3.867-4.000 | navy mat | transition | hold | cut | no |
| scene08 | 4.000-4.233 | photo on navy mat | memory | double-shrink 1 | size step | no |
| scene09 | 4.233-4.467 | smaller photo on mat | memory | double-shrink 2 | flash | no |
| scene10 | 4.467-4.500 | white | flash | — | cut | onset |
| scene11 | 4.500-5.800 | wide photo | rush | push-in + pan, receipt-rush from 5.2 s | flash | no |
| scene12 | 5.800-6.867 | tall photo + inset | memory | inset photo 5.93 s, note card 6.47 s | cut | onset 5.817 |
| scene13 | 6.867-7.367 | note card on white | memory | hold | cut | no |
| scene14 | 7.367-8.700 | orange mat + two photos | crew | split-stack | flash | no |
| scene15 | 8.700-11.733 | framed photos | memories | push-in, sepia insert 10.1 s, wobble 10.83 s | cut | onsets 8.98–10.39 inside |
| scene16 | 11.733-12.167 | cutout on white | product | step-scale | cut | onset 11.714 |
| scene17 | 12.167-15.322 | photos → illustration → lockup | end card | photo size step 13.033 s, illustration 13.133 s, lockup 14.0 s, slam 14.8 s | end | onsets 13.08, 14.0 |

## 10. Audio

One stereo stream; 26 onsets (~131 bpm estimate), dense at 4.4–6.8 s and 12.6–14.4 s. Voiceover and
sound design not assessed from the analysis.

## 11. Open questions

- 1.067 s: `check` pairs the reference cut with a render change 0.1 s later although word timing matches
  frame for frame (zoom 0.8–1.3). Likely detection strength, not timing; re-check with real copy and type.
- 13.6–14.8 s: the reference end card keeps a faint drift the recreation holds still.

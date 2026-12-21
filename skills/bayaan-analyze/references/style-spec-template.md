# Style spec: <reference name>

Reference: `.bayaan/reference/<name>/` · <duration> s · <fps> fps · <width>x<height> · <aspect>
Analyzed at <analyze fps> fps; zooms: <list of zoom ranges>

## 1. Summary

Two or three sentences: genre (kinetic type, product montage, footage edit), energy, what makes it work.

## 2. Pacing and cut rhythm

- Scenes: <n> (<shortest> s to <longest> s, median <median> s)
- Music: ~<bpm> bpm; beat period <seconds> s = <frames> frames
- Cuts on beats: <k> of <n> (list exceptions with timestamps)
- Structure: <acts or sections with time ranges, e.g. hook 0-3 s, build 3-8 s, drop 8 s, outro>
- Holds: typical text or shot hold <seconds> s; longest hold <seconds> s at <timestamp>

## 3. Layout grid

- Safe margins: <px or % of width/height>
- Grid: <columns/rows, alignment (centred, left rail, thirds)>
- Recurring layouts: <name> - <description> (scenes <ids>)

## 4. Typography

| Role | Look (describe, do not name the reference's brand) | Size (% of height) | Case / tracking | Container (`none / naked`, `pill`, `card`, `blur`, `border`) | Legibility (`stroke`, `shadow`, `none`) | Font class & color count | Seen at |
|---|---|---|---|---|---|---|---|
| Hero | | | | | | | |
| Supporting | | | | | | | |
| Caption / small | | | | | | | |

Text behaviour: words per screen, line breaks, emphasis treatment (colour, scale, weight).
Container fidelity: explicitly record whether text sits naked directly on footage (`none`) vs. inside a pill, card, border, or blur panel, and note whether labels use geometric sans vs. monospace.

## 5. Colour

- Background(s): <hex> (palette.json scenes <ids>)
- Foreground / type: <hex>
- Accent(s): <hex> - used for <numbers, highlights, logo>
- Colour changes per scene or per beat: <pattern>

## 6. Motion vocabulary

| Name | What moves | Duration (s / frames) | Easing (from zoom energy) | Evidence |
|---|---|---|---|---|
| slam-in | | | | `.bayaan/zoom/<range>` |
| | | | | |

Global rules: entrance/exit symmetry, overshoot, stagger between words/letters (<frames>), motion blur.

## 7. Transitions

| Type | Duration | Where | Notes |
|---|---|---|---|
| Hard cut | 0 | most scenes | on beat? |
| | | | |

## 8. Camera moves

Push-ins, pans, whips, parallax, continuous zooms: speed (px/s or scale per second), easing, direction, at <timestamps>.

## 9. Per-scene table

| Scene | refRange (s) | Layout | Content role (hook, claim, product, proof, CTA) | Motion (vocabulary names) | Transition out | Beat-synced? |
|---|---|---|---|---|---|---|
| scene01 | 0.000-1.067 | | | | | |

## 10. Audio

Music character, drops and silences (timestamps), sound effects tied to motion, voiceover (yes/no).

## 11. Open questions

- <what is still unclear> - resolve with `bayaan zoom <video> --from <s> --to <s>`

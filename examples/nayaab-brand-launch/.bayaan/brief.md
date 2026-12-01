# Nayaab: brand launch - Editor Brief (Remotion)

A ~60-second Swiss-style typography and motion-graphics video for **Nayaab**, the author's Bengaluru
product for meeting people in person (as described by the source project's copy: no swipes, no bios,
verified places, live chat). Structure, pacing and motion follow the `livingbridge` reference
(`.bayaan/style-spec.md`); all content, copy and music are Nayaab's own.

Voiceover: no. Carried by typography, geometry and music.

---

## 1. Goals

- **Hook in 5 seconds:** the wordmark, then "We refactored our face." - this is a relaunch.
- **Make the viewer feel:** dating and social apps got tiring; this one is about real tables in real places.
- **Leave them with** one action: [TBD: install / waitlist URL].
- **Audience:** [TBD: confirm] the copy speaks to Bengaluru tech workers (startup, LLM and PG jokes).
  **Tone:** dry, self-aware, precise. Not cute, not corporate.

---

## 2. Technical spec

| Item | Value |
|---|---|
| Framework | Remotion, TypeScript (scaffolded by `bayaan new`) |
| Resolution | 1920x1080 (16:9), from the reference `meta.json` |
| Frame rate | 30 fps for the 1:1 phase (reference fps); 60 fps after the checkpoint |
| Duration | 60.067 s = 1802 frames @30 / 3604 @60 (1:1 with the reference) |
| Audio | [TBD: licensed music] |
| Output | H.264 MP4 |

### Assets

| Asset | Path | Status |
|---|---|---|
| Logo | text lockup (Kannada mark "ನಯಾಬ್" + "Nayaab" in Inter) | supplied (text only) |
| Fonts | `@fontsource/inter`, `@fontsource/noto-sans-kannada` | supplied |
| Product shots / footage | none: the reference has none | n/a |
| Music | `public/audio/music.mp3` | [TBD] |

### Compositions

- `NayaabBrandLaunch`: the full cut (primary deliverable)

---

## 3. Architecture rules

1. **All timing is data-driven** in `src/timeline.ts`; never hard-code frame numbers in scenes.
   Internal beats inside a scene are `marks` (reference seconds) read with `mark(scene, name)`.
2. One `<Sequence>` per scene; scenes use `useCurrentFrame()` relative to their own start.
3. Shared palette, fonts and easings in `src/theme.ts` so the video reads as one system.
4. Beats live in `timeline.ts`; key entrances and cuts snap to the bar grid (2.267 s).
5. Remotion specifics (fonts, audio): follow the `remotion-best-practices` skill.

---

## 4. Look remap

| Reference role (style spec) | Brand value |
|---|---|
| Background | off-white `#F0EBE8`, black `#000000`, sand `#CCC4B5` / `#E3DFD9` |
| Type | black on light, white on dark |
| Accent (dots, full stops) | poppy `#E03C39` |
| Pattern accent (reference deep blue) | sky blue `#2DA8FF` |
| Hero type (geometric grotesk) | Inter 500/600, -0.04em |
| Supporting type | Inter 400/500 + Noto Sans Kannada (Kannada script required) |
| Logo moments (scenes 01, 03, 20) | Kannada mark + Latin wordmark, text only |

---

## 5. Scene breakdown

Times come from `timeline.ts` (`refRange`). Each text screen holds ~1.5–2 s after it settles, 2–5 words,
matching the reference density.

### Act 1: Identity (0–14.2 s)
*Music: [TBD].*

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene01 | 0.000-2.800 | logo intro | ನಯಾಬ್ Nayaab | text lockup | lockup-wipe |
| scene02 | 2.800-5.067 | claim | We refactored / our face. | — | word-rise, grid-hint |
| scene03 | 5.067-7.333 | logo on grid | ನಯಾಬ್ Nayaab, oversized | text lockup | zoom-settle |
| scene04 | 7.333-9.633 | palette | White, Black, Poppy, Sand, Sky Blue + one joke each | — | pop-stretch |
| scene05 | 9.633-11.900 | typeface | Inter · "For sentences you don't need an LLM to write." | — | type-on, weight steps |
| scene06 | 11.900-14.200 | claim | Consciousness requires witnesses. | — | word-rise |

### Act 2: Philosophy (14.2–30.1 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene07 | 14.200-18.733 | claim → grid | This is perception | — | word-rise, shrink-to-dot, 4×4 grid |
| scene08 | 18.733-19.900 | punchline | outside a delivery-app order history. | — | word-rise |
| scene09 | 19.900-21.033 | coverage | Deploying across HSR / Koramangala / Indiranagar / Church St | — | odometer |
| scene10 | 21.033-23.200 | setup | Every table you claim ● | — | word-rise, dot drop |
| scene11 | 23.200-27.267 | proof | is one less Friday spent / explaining your startup to a golden retriever. → Zero algorithms ● | — | diagonal-wave; dot field |
| scene12 | 27.267-30.100 | ticker | pretending to understand your soul. | — | ticker, shape ribbon |

### Act 3: Proof (30.1–50.6 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene13 | 30.100-30.133 | flash | — | — | flash |
| scene14 | 30.133-34.667 | interests | Riemann Hypothesis · Bad Board Games · 7 AM Suffering · Unsolicited Opinions | — | quadrant-slide |
| scene15 | 34.667-36.933 | setup | engineered purely to | — | word-rise |
| scene16 | 36.933-43.767 | claim | trick you / into leaving / your PG. → Verified coordinates. | — | circle-expand |
| scene17 | 43.767-46.033 | places | 1–4 [TBD: café names] on a dotted city map | — | pins pop |
| scene18 | 46.033-50.600 | local | Runs on ಕನ್ನಡ gossip / and ₹400 filter coffee. | — | circle-curtain |

### Act 4: Resolve (50.6–60.07 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene19 | 50.600-55.167 | product | New UI. Same city. → no swipes, no influencers, / no 'let's circle back' | — | dot-tunnel |
| scene20 | 55.167-60.067 | end card | we're back. → lockup + "Proof that other humans still exist." | text lockup | outward-reveal, lockup-wipe |

---

## 6. Audio

- Reference audio (`public/audio/reference.*`) is a timing guide for the 1:1 phase only; it is never
  published and is not in this example.
- Brand music: [TBD], licensed for social and web. Re-derive the bar grid from it before retiming.
- No voiceover, no demo audio.

---

## 7. After the checkpoint (improvisation)

- Raise FPS to 60 for smoother wipes and slides (`FPS` in `timeline.ts`; frames rescaled, `refRange`
  unchanged).
- Replace the reference's 22–30 s mosaic and sector ticker with the Nayaab wave and ribbon variants.
- Simplify the end card to the minimal lockup + tagline.
- Retime to the brand music once supplied; `check` no longer applies to retimed ranges.

---

## 8. Open items and placeholders

- [ ] Music track and its bar grid
- [ ] Install / waitlist URL for the end card
- [ ] Café names for scene17 (currently `[TBD: café]`; real venues need permission)
- [ ] Confirm the neighbourhood list in scene09 matches where Nayaab is live

---

## 9. Accuracy guardrails

- Product claims (no swipes, no bios, verified places, live chat, new UI) come from the source project's
  copy (author); do not add features.
- Neighbourhoods in scene09 must be places Nayaab actually covers (author to confirm).
- Third-party businesses and apps as text only, and only with permission; the source project's delivery
  app and café names are replaced here.
- Never reuse the reference's copy: the source line "Fuelled with ಕನ್ನಡ knowledge" swapped one word of the
  reference's line, so scene18 now reads "Runs on ಕನ್ನಡ gossip".

---

## 10. Deliverables and order of work

1. 1:1 recreation passing `bayaan check`, committed as the checkpoint.
2. `NayaabBrandLaunch` render at 60 fps with brand music.
3. This Remotion project, runnable with `npm install && npm run dev`.

Order: acts 1–2 first, preview; then the proof section, where most of the drift was.

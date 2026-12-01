# Example Chai Co.: photo montage reel - Editor Brief (Remotion)

A ~15-second vertical photo-montage reel for **Example Chai Co.**, a placeholder for a tea café brand
(the source project used a real café chain; its name and photos are not part of this example). Structure,
pacing and motion follow the `let-it-rip` reference (`.bayaan/style-spec.md`); all content, photos, copy
and music must be the brand's own.

Voiceover: no. Carried by photos, three slam words, stickers and music.

---

## 1. Goals

- **Hook in 1.5 seconds:** two kitchen photos, then three slam words ("WHO / ORDERED / THIS").
- **Make the viewer feel:** the rush and warmth of a busy chai counter, through the crew's own photos.
- **Leave them with** one action: [TBD: visit / follow].
- **Audience:** the café's regulars and Instagram followers. **Tone:** fast, warm, a little nostalgic.
  Not polished-corporate.

---

## 2. Technical spec

| Item | Value |
|---|---|
| Framework | Remotion, TypeScript (scaffolded by `bayaan new`) |
| Resolution | 1080x1920 (9:16); reference is 720x1280, same aspect |
| Frame rate | 30 fps (reference fps) |
| Duration | 15.322 s = 460 frames (1:1 with the reference) |
| Audio | [TBD: licensed music] |
| Output | H.264 MP4 |

### Assets

| Asset | Path | Status |
|---|---|---|
| Logo | text lockup in `theme.sans` | placeholder text |
| Fonts | `@fontsource/anton`, `@fontsource/montserrat`, `@fontsource/caveat` | supplied |
| Photos (15 slots) | `public/photos/` | [TBD]: labelled `PhotoSlot` placeholders |
| Product cutouts (2, transparent PNG) | `public/photos/` | [TBD]: `CutoutSlot` placeholders |
| Music | `public/audio/music.mp3` | [TBD] |

### Compositions

- `CafeMontage`: the full reel

---

## 3. Architecture rules

1. **All timing is data-driven** in `src/timeline.ts`; scenes read internal beats with `mark(scene, name)`.
2. One `<Sequence>` per scene; scenes use `useCurrentFrame()` relative to their own start.
3. Shared palette and fonts in `src/theme.ts`.
4. Keep every step hard (no easing) except push-ins and the wobble: that is the reference's character.
5. Remotion specifics (images, fonts, audio): follow the `remotion-best-practices` skill.

---

## 4. Look remap

| Reference role (style spec) | Brand value |
|---|---|
| Background (white wall) | `#FCFCFC` |
| Type | near-black `#0A0A0A` slam words, ink navy `#1B253B` end card |
| Mat 1 (deep navy) | slate navy `#0F1B33` |
| Mat 2 (orange) | warm amber `#E86F1F` |
| Hero type (ultra-condensed grotesk) | Anton |
| Supporting type (heavy geometric sans) | Montserrat 800/900 |
| Handwritten card | Caveat 700 |
| Logo moment (end card) | two-line text lockup: EXAMPLE / CHAI CO. |

---

## 5. Scene breakdown

Times come from `timeline.ts` (`refRange`). Photos hold 0.2–1.3 s, exactly as the reference.

### Act 1: Hook (0–1.633 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene01 | 0.000-1.067 | hook | two kitchen photos, flash, WHO | 2 photos | push-in, flash, slam-stack |
| scene02 | 1.067-1.167 | hook | + ORDERED | — | slam-stack |
| scene03 | 1.167-1.633 | hook | + THIS | — | slam-stack |

### Act 2: Collage (1.633–4.5 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene04 | 1.633-1.867 | collage | order screen, small | photo | hold |
| scene05 | 1.867-2.700 | collage | order screen, large; cup cutout, order ticket, brand plaque | photo, cutout | snap-expand, pop |
| scene06 | 2.700-3.867 | collage | plaque climbs; storefront at night opens behind it | photo | plaque-climb |
| scene07–09 | 3.867-4.467 | memory | team portrait on a slate-navy mat | photo | double-shrink |
| scene10 | 4.467-4.500 | flash | — | — | flash |

### Act 3: Memories (4.5–11.733 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene11 | 4.500-5.800 | rush | kitchen line; receipt roll | photo | push-in, receipt-rush |
| scene12 | 5.800-6.867 | memory | counter photo, street inset, note card | 2 photos | inset |
| scene13 | 6.867-7.367 | memory | note card alone: "Same kettle. / Same corner. / Since [TBD]." | — | hold |
| scene14 | 7.367-8.700 | crew | two crew photos on warm amber | 2 photos | split-stack |
| scene15 | 8.700-11.733 | memories | quiet moment, archive photo (sepia), crew celebrating | 3 photos | push-in, wobble |

### Act 4: End card (11.733–15.322 s)

| Scene | refRange (s) | Role | Text / content | Assets | Motion |
|---|---|---|---|---|---|
| scene16 | 11.733-12.167 | product | iced drink cutout | cutout | step-scale |
| scene17 | 12.167-15.322 | end card | shoes after a shift, receipt roll, kettle line art, EXAMPLE / CHAI CO. | 2 photos | size step, step-scale, slam |

---

## 6. Audio

- Reference audio is a timing guide for the 1:1 phase only; it is never published and is not in this example.
- Brand music: [TBD], licensed for Instagram/Reels. Keep its downbeat near 0.0 s and 4.47 s so the flash
  frames still land.

---

## 7. After the checkpoint (improvisation)

The source project's improvisation turned the reel into a personal farewell piece (new copy on the
ticket, receipt, plaque and note, transparent cutouts, a live-ticking order ticket and scanline glare on
the order screen). For a brand version, keep the 1:1 timing and change only:

- the copy on the ticket, receipt, plaque and note card;
- real cutouts for the two product moments;
- optional: a 1:1 square cut that crops the wall, not the photos.

---

## 8. Open items and placeholders

- [ ] 15 photos and 2 cutouts (see `public/README.md`; each slot is labelled in the composition)
- [ ] Music track
- [ ] Brand name, founding year (`EST. [TBD]`, `Since [TBD]`), end-card line `[TBD: brand line]`
- [ ] Final note-card copy

---

## 9. Accuracy guardrails

- Every photo must be the brand's own (crew, kitchen, storefront) with consent of the people shown.
- No year, menu item or price on screen unless the brand confirms it.
- Never reuse the reference's copy: the source checkpoint reused the reference's three slam words; this
  example uses the source project's own later words "WHO / ORDERED / THIS".
- No third-party logos (delivery apps, POS screens) visible in photos.

---

## 10. Deliverables and order of work

1. 1:1 recreation passing `bayaan check`, committed as the checkpoint.
2. `CafeMontage` render with brand photos and music.
3. This Remotion project, runnable with `npm install && npm run dev`.

# <Brand>: <video title> - Editor Brief (Remotion)

A ~<duration>-second <style, e.g. kinetic typography and product motion> video for **<Brand>**, <one-line
product description>. Structure, pacing and motion follow the `<reference name>` reference
(`.bayaan/style-spec.md`); all content, assets, copy and music are <Brand>'s own.

Voiceover: <yes/no>. Carried by <typography, product footage, music, demo audio>.

---

## 1. Goals

- **Hook in <n> seconds:** <the tension or promise shown first>.
- **Make the viewer feel:** <the one emotion or belief>.
- **Leave them with** one action: <download, visit, buy, follow>.
- **Audience:** <who>. **Tone:** <three adjectives>. Not <what to avoid>.

---

## 2. Technical spec

| Item | Value |
|---|---|
| Framework | Remotion, TypeScript (scaffolded by `bayaan new`) |
| Resolution | <width>x<height> (<aspect>), from the reference `meta.json` |
| Frame rate | <fps> fps (reference fps) |
| Duration | <seconds> s = <frames> frames (1:1 with the reference until the checkpoint) |
| Audio | <brand music file> (licensed) <+ demo/VO clips> |
| Output | H.264 MP4 <+ other masters or aspect ratios> |

### Assets

| Asset | Path | Status |
|---|---|---|
| Logo | `public/brand/logo.svg` | supplied / [TBD] |
| Fonts | `public/fonts/` or `@remotion/google-fonts` | |
| Product shots / footage | `public/brand/...` | |
| Music | `public/audio/music.mp3` | |

### Compositions

- `<Main>`: the full cut (primary deliverable)
- <optional cutdowns, e.g. 30 s and 15 s> reusing the same scenes and `timeline.ts`

---

## 3. Architecture rules

1. **All timing is data-driven** in `src/timeline.ts`; never hard-code frame numbers in scenes.
2. One `<Sequence>` per scene; scenes use `useCurrentFrame()` relative to their own start.
3. Shared palette, fonts and easings in `src/theme.ts` so the video reads as one system.
4. Beats live in `timeline.ts`; key entrances and cuts snap to the nearest beat.
5. Remotion specifics (fonts, audio, video, ducking): follow the `remotion-best-practices` skill.

---

## 4. Look remap

| Reference role (style spec) | Brand value |
|---|---|
| Background | <hex> |
| Type | <hex> |
| Accent (numbers, highlights, logo) | <hex> |
| Hero type (<reference description>) | <brand display font> |
| Supporting type | <brand text font> (<required scripts, e.g. Devanagari>) |
| Logo moments (<scenes>) | <brand logo treatment> |

---

## 5. Scene breakdown

Times come from `timeline.ts` (`refRange`). Each text screen holds about <s> s, max <n> words, matching
the reference density.

### Act <n>: <name> (<start>-<end> s)
*Music: <character>.*

| Scene | refRange (s) | Role | Text / content | Assets | Motion (style spec vocabulary) |
|---|---|---|---|---|---|
| scene01 | 0.000-1.067 | hook | <copy> | <asset> | <slam-in> |

---

## 6. Audio

- Reference audio (`public/audio/reference.*`) is a timing guide for the 1:1 phase only; it is never published.
- Brand music: <file>, licensed for <use>. Drops and builds: <timestamps once known>.
- <Demo or VO clips, ducking, sound effects.>

---

## 7. After the checkpoint (improvisation)

Changes that deliberately leave the 1:1 timeline, applied only after the recreation is committed:

- <scene additions, reordering, music-driven retiming, extra aspect ratios, cutdowns and trim order>

---

## 8. Open items and placeholders

Do not invent these. Leave a clearly marked `[TBD: ...]` placeholder.

- [ ] <music / beat map>
- [ ] <logo file and final palette>
- [ ] <figures, URLs, final copy decisions>

---

## 9. Accuracy guardrails

Claims that must stay true (with their source):

- <claim> (source: <README, site, user>)
- <what must not be implied, e.g. unsupported platforms, offline when it is not>
- <third-party names as text only, no logos>

---

## 10. Deliverables and order of work

1. 1:1 recreation passing `bayaan check`, committed as the checkpoint.
2. <Main> render, then cutdowns.
3. The Remotion project, runnable with `npm install && npm run dev`, with a README on changing timings
   (`timeline.ts`) and swapping music.

Order: hook and first act first, preview early; feedback on feel and pacing beats a finished but
off-target full cut.

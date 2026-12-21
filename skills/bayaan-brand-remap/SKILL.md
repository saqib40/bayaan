---
name: bayaan-brand-remap
description: Map a brand's assets, copy, logo, palette, fonts and music onto the scene structure of an analyzed reference and write the editor brief `.bayaan/brief.md`. Use after writing the style spec and before `bayaan new` or recreating scenes, and again before improvising on the 1:1 checkpoint.
---

# Brand remap: write `.bayaan/brief.md`

The brief keeps the reference's structure (scene count, timing, motion vocabulary) and replaces all of its
content with the brand's. It is the contract for the recreation and the improvisation that follows.

## Inputs

- `.bayaan/style-spec.md` (from `bayaan-analyze`): per-scene table, motion vocabulary, pacing.
- `.bayaan/reference/<name>/meta.json`, `scenes.json`, `beats.json`: resolution, fps, duration, cuts, beats.
- From the brand (ask the user, or read their repo/site/README): product facts, audience, tone, logo
  files, fonts, palette, product shots or footage, music (licensed), URLs and calls to action.

## Steps

1. **Inventory brand assets** with file paths under `public/` (logo, fonts, images, video, audio) and
   mark each as supplied or missing.
2. **Assign a role to every reference scene** from the style spec (hook, problem, reveal, claim, demo,
   proof, montage, CTA, end card). Group scenes into acts.
3. **Map brand content onto each role**: one row per scene with `refRange`, the brand copy, assets, and
   the motion carried over from the reference (by vocabulary name). Match the reference's density: if the
   reference holds ~1 s with three words, do not write a sentence.
4. **Remap the look**: brand palette onto the reference's colour roles (background, type, accent), brand
   fonts onto its type roles, brand logo onto its logo moments. Record these for `src/theme.ts`.
5. **Plan audio**: brand music replaces the reference audio. Note the beat map to re-derive and how scene
   durations follow it after the checkpoint.
6. **Write guardrails and placeholders** (below), then the order of work.

Use `references/brief-template.md` as the skeleton.

## Rules

- Do not invent facts, numbers, claims, URLs, testimonials or assets. Use a clearly marked placeholder
  (`[TBD: ...]`) and list it under open items.
- Every product claim must trace to a source the user gave you; put it in the accuracy guardrails.
- **Typography container fidelity:** never invent cards, pills, borders, status dots, blur panels, monospace
  index labels (`01/05`), or rainbow per-item accents that are absent in the analyzed reference. Match the
  reference's container treatment (`none / naked`, `pill`, `card`, `stroke`, `shadow`) and color restraint.
  - *SaaS / product commercial:* match clean geometric UI frames, cards, or subtle dividers only where the
    reference uses them.
  - *Creator / YouTube / gaming longform:* when the reference places naked white text directly over footage,
    keep it naked (drop shadow or stroke only) — e.g., unboxed lowercase `pov:` tags, unboxed subtitles,
    naked tabular timers, and full-bleed floating rule text. Watch out for cliché trailer end-cards (fading
    to black with a single lowercase word ending in a period) unless the reference actually does that.
- Never reuse the reference's copy, logo, footage, characters or music. Similar rhythm is fine; similar
  words are not.
- No third-party logos unless the user confirms the right to use them; set names as text instead.
- The 1:1 recreation keeps the reference's timeline. Note creative changes (new scenes, reordered acts,
  cutdowns, music-driven timing) in a separate "after checkpoint" section so they do not leak into the
  1:1 phase.
- Keep the brief in the project and commit it with the checkpoint.

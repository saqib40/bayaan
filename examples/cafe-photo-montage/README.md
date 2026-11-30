# Example: café photo-montage reel (footage-heavy)

A 15-second, 9:16 photo-montage reel for a tea café, recreated 1:1 from a reference with Bayaan. Derived
from the author's real project (`chayoos` in the `nayaab-ads` repository), with every photo replaced by
a labelled placeholder and the real café brand replaced by the placeholder **Example Chai Co.**

## The reference

A 15.3-second vertical edit titled "let it rip" in the source project, cut from stills and clips of the
FX television series *The Bear* and ending on the series' title. The editor was not recorded. It is not
included here and must not be committed; keep your local copy outside the repository.

In words: framed photos sit in the middle of a white "gallery wall". After two kitchen shots and a
one-frame white flash, three condensed words slam in one per cut, filling the frame. A photo snaps from
small to large while three stickers pop on top; the bottom sticker climbs to the centre in hard steps and
a street photo opens behind it. A navy mat holds a portrait that shrinks on the next cut; a receipt roll
scrolls over a darkened kitchen; a handwritten card replaces an inset photo; two crew photos overhang an
orange mat; a sepia insert and a wobbling celebration shot lead to a product cutout that steps in scale,
then a line-art illustration and a two-line title lockup. Almost nothing eases: it is all hard steps.
Full analysis: [`.bayaan/style-spec.md`](.bayaan/style-spec.md).

## The brand

The source project was made for a real tea-café chain using the author's own photos. Neither the chain's
name nor any photo is included: the brand is the placeholder "Example Chai Co.", photos are `PhotoSlot`
blocks labelled with what to shoot, and `public/README.md` lists the 15 photos and 2 cutouts to supply.
Mapping and guardrails: [`.bayaan/brief.md`](.bayaan/brief.md).

## Commands, in order

```bash
bayaan doctor
bayaan analyze ~/refs/let-it-rip.mp4 --name let-it-rip --fps 8   # fast cuts (median 0.5 s): 8 fps, not 4
# write .bayaan/style-spec.md and .bayaan/brief.md
bayaan new cafe-photo-montage --from-ref let-it-rip               # 17 scene stubs, 30 fps, 720x1280
cd cafe-photo-montage && npm install
# set WIDTH/HEIGHT to 1080x1920 in timeline.ts (same aspect), recreate scenes 01-17
bayaan check
bayaan zoom ~/refs/let-it-rip.mp4 --from 12.9 --to 13.4           # the window with a cut hint
bayaan diff --from 13 --to 15.32
bayaan zoom ~/refs/let-it-rip.mp4 --from 0.8 --to 1.3             # the other cut hint
git add -A && git commit -m "checkpoint: let-it-rip 1:1 recreation before improvisation"
# improvise (brief §7): brand copy on the stickers, real cutouts, brand music
```

## What the repair loop caught

Real `bayaan check` runs against the reference (renders at half resolution).

| Render | Verdict | Worst windows and hints |
|---|---|---|
| Source project's checkpoint (built before Bayaan) | OK, max 0.152 | 13–15 s: cut at 13.13 s is 0.10 s early · 0–2 s: cut at 1.07 s is 0.10 s late · note: render is 15.211 s, reference 15.322 s |
| This example, ported with the source timing | OK, max 0.174 | the same two 0.10 s cut hints; no length note (the timeline keeps `bayaan new`'s 460 frames) |
| After the 13.13 s fix | OK, max 0.224 | 13.13 s cut matched at 0.00 s; worst window is now motion only (13.5–15.32 s) |

- **13.13 s** (zoom 12.9–13.4): the source project put the illustration on screen at 13.033 s. The zoom
  shows the receipt photo *stepping down in size* at 13.033 s, the illustration landing at 13.133 s, and
  settling one frame later (the source held the large size for 14 frames). Fixed with the `shrink`,
  `engraving` and `settle` marks in `timeline.ts`.
- **1.07 s** (zoom 0.8–1.3): the words land on exactly the reference's frames (0.933, 1.067, 1.167 s),
  so the hint was left alone and recorded as an open question in the style spec.
- **Length:** the source composition was 456 frames (15.2 s) against a 15.322 s reference; `bayaan new`
  sets 460 frames, so the end card holds to the true end.

## Lessons

- **Footage-heavy baselines are higher.** With placeholder blocks instead of photos, luma, palette and
  SSIM differ everywhere; still every window stays under 0.35 because cuts and motion match. Follow the
  ranking and the cut hints, not the absolute scores (see the `bayaan-repair-loop` skill).
- **Zoom before you trust your eyes.** At 8 fps the 13.03 s size step and the 13.13 s illustration look
  like one event; at 30 fps they are two.
- **Keep the flash frames.** The one-frame white flashes at 0.9, 4.467, 5.8 and 8.7 s are real cuts;
  dropping one costs a missing cut.
- **The 1:1 phase copies structure, not words.** The source checkpoint reused the reference's three slam
  words; this example uses the source project's own later copy ("WHO / ORDERED / THIS").
- **Resolution can change, aspect cannot.** 1080x1920 diffs cleanly against a 720x1280 reference.

## Project layout

```
.bayaan/style-spec.md, brief.md          agent-written spec and brief
.bayaan/reference/let-it-rip/*.json      meta, scenes, beats, palette from `bayaan analyze`
src/timeline.ts                          single source of timing truth, with per-scene `marks`
src/theme.ts                             palette, mats, fonts
src/scenes/Scene01-17.tsx                one component per reference scene
src/components/                          PhotoSlot, Stickers (ticket, receipt, plaque, note, line art), SlamWords, Wall
public/                                  empty: see public/README.md
```

`meta.json` points `source` at `let-it-rip.mp4`; re-run `bayaan analyze` on your own copy to restore
frames and the contact sheet before using `check`, `diff` or `zoom`.

## Run

```bash
npm install
npm run dev          # Remotion Studio
npm run typecheck
npm run render       # out/cafe-photo-montage.mp4
```

Remotion is free for individuals and companies of up to three people; larger companies need a Remotion
company license: https://remotion.dev/license

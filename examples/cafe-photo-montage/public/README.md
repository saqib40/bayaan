# public/

Intentionally empty: this example ships no media. Every photo is a labelled `PhotoSlot` placeholder and
every cutout a `CutoutSlot` (`src/components/`), so the project renders without assets.

To use real assets, add them here and swap the placeholder for `<Img src={staticFile("photos/<file>")} />`
with the same size, transform and filter.

| Supply | Suggested path | Used in |
|---|---|---|
| Morning stock run (landscape) | `photos/stock-run.jpg` | scene01 |
| Barista at the counter (landscape) | `photos/barista.jpg` | scene01 |
| Order screen in the kitchen (portrait) | `photos/order-screen.jpg` | scene04, scene05 |
| Signature cup, transparent PNG | `photos/cup-cutout.png` | scene05, scene06 |
| Storefront at night (landscape) | `photos/storefront.jpg` | scene06 |
| Team portrait before a shift (portrait) | `photos/team.jpg` | scene08, scene09 |
| Kitchen line in the rush (landscape) | `photos/kitchen-line.jpg` | scene11 |
| Counter with window reflection (portrait) | `photos/counter.jpg` | scene12 |
| Street outside (landscape) | `photos/street.jpg` | scene12 |
| Crew mid-pour (landscape) | `photos/crew-pour.jpg` | scene14 |
| Crew plating (landscape) | `photos/crew-plating.jpg` | scene14 |
| Quiet moment, close-up (landscape) | `photos/quiet.jpg` | scene15 |
| Opening day, archive (landscape, shown sepia) | `photos/archive.jpg` | scene15 |
| Crew celebrating (landscape) | `photos/celebrating.jpg` | scene15 |
| Iced drink, transparent PNG | `photos/drink-cutout.png` | scene16 |
| Worn shoes after a double shift (landscape) | `photos/shoes.jpg` | scene17 |
| The day's receipt roll (landscape) | `photos/receipt.jpg` | scene17 |
| Licensed brand music | `audio/music.mp3` | set `music` in `src/timeline.ts` |

Use only the brand's own photos, with consent of the people in them. The reference video and its audio
are third-party: keep them outside the repository.

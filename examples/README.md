# Examples

Two recipes made with the Bayaan workflow, derived from the author's real projects. Each is a standalone,
buildable Remotion project in the shape `bayaan new` generates, with the agent-written
`.bayaan/style-spec.md` and `.bayaan/brief.md`, the small reference JSON from `bayaan analyze`, and a
README with the exact commands, what the repair loop caught, and lessons.

| Example | Reference style | Format | Shows |
|---|---|---|---|
| [`nayaab-brand-launch`](nayaab-brand-launch/) | Swiss motion-graphics brand launch | 60 s, 16:9, 60 fps | weak cuts, geometric wipes, `check` from DRIFT to OK in four fixes, FPS change after the checkpoint |
| [`cafe-photo-montage`](cafe-photo-montage/) | Fast vertical photo montage | 15 s, 9:16, 30 fps | footage-heavy baselines, 8 fps analysis, a 0.10 s cut fix found by zooming, placeholder photo slots |

No reference media, renders, photos or audio are included: references are described in words and
credited; every brand photo is a labelled placeholder. The examples are not npm workspaces, so they do
not add to the monorepo install. To try one:

```bash
cd examples/nayaab-brand-launch
npm install
npm run dev
```

To run `bayaan check`, `diff` or `zoom` you need your own copy of the reference: re-run
`bayaan analyze <your copy> --name <reference name>` inside the example first.

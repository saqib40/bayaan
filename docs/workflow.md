# Workflow guide

How to go from a reference video to your own Remotion video with Bayaan and a coding agent. The agent skills
installed by `bayaan init` encode the same process; this page is the human-readable version. Exact options are in
the [CLI reference](cli-reference.md).

Install [Bayaan](installation.md) first (`npm install -g bayaan`). The commands below
assume the `bayaan` executable is on PATH. The CLI measures and scaffolds; a coding agent still implements
your scenes.

## The idea

1. **Analyze** the reference into frames, cuts, beats and a palette.
2. **Study** it and write a style spec, then a brief that maps your brand onto its structure.
3. **Scaffold** a Remotion project whose timeline already matches the reference.
4. **Recreate 1:1**: same timing, your content.
5. **Repair**: measure drift, zoom into the worst range, fix, verify, repeat.
6. **Checkpoint**: commit the matched recreation.
7. **Improvise** on top of it.

The 1:1 recreation is the point of leverage. Once your version moves like the reference, every later creative
change starts from a structure that already works, and you can always diff back to the checkpoint.

## Phases and gates

| # | Phase | You or your agent run | Move on when |
|---|---|---|---|
| 1 | Setup | `bayaan init`, `bayaan doctor` | `doctor` exits 0 |
| 2 | Analyze | `bayaan analyze <video> --name <name>` | `.bayaan/reference/<name>/` has frames, scenes, beats, palette, contact sheet |
| 3 | Style spec | agent follows `bayaan-analyze`, zooming where needed | `.bayaan/style-spec.md` describes every scene |
| 4 | Brief | agent follows `bayaan-brand-remap` | `.bayaan/brief.md` maps every scene to brand content, open items marked |
| 5 | Scaffold | `bayaan new <dir> --from-ref <name>`, `npm install` | `npm run typecheck` passes, Studio opens |
| 6 | Recreate | agent builds scenes in reference order | every scene implemented, render length = reference length |
| 7 | Repair | agent follows `bayaan-repair-loop` | `bayaan check` exits 0 (footage-heavy: see below) |
| 8 | Checkpoint | `git commit` | clean commit, no reference media staged |
| 9 | Improvise | agent applies the brief's creative changes | brief deliverables met |

To start, tell your agent something like: "Follow the bayaan-workflow skill to recreate `~/refs/launch.mp4` for
our brand. The brand assets are in `brand/`." The skill makes it stop at each gate.

## Worked example: Nayaab brand launch

[`examples/nayaab-brand-launch`](../examples/nayaab-brand-launch/) is a 60 s, 16:9 Swiss motion-graphics brand
launch recreated from a third-party reference ("Livingbridge Brand Launch"). The reference is not in the
repository; only its small analysis JSON, the style spec and the brief are.

**Analyze.** Scenes are about 2.3 s long, so the default 4 fps is enough. A second pass at a lower scene threshold
finds weak cuts on same-colour backgrounds:

```bash
bayaan doctor
bayaan analyze ~/refs/livingbridge.mp4 --name livingbridge
bayaan analyze ~/refs/livingbridge.mp4 --name lb-weak --fps 1 --scene-threshold 0.2
```

**Spec and brief.** The agent reads the contact sheet and frames, zooms into each transition, and writes
[`.bayaan/style-spec.md`](../examples/nayaab-brand-launch/.bayaan/style-spec.md) (type, grid, palette roles, motion
vocabulary, per-scene timing) and [`.bayaan/brief.md`](../examples/nayaab-brand-launch/.bayaan/brief.md) (Nayaab
copy, palette and fonts mapped onto each reference scene).

**Scaffold and recreate.**

```bash
bayaan new nayaab-brand-launch --from-ref livingbridge   # 20 scene stubs, 30 fps, 1920x1080
cd nayaab-brand-launch && npm install
```

The agent fills `src/scenes/Scene01.tsx` to `Scene20.tsx` in order, keeping all timing in `src/timeline.ts`, and runs
`bayaan diff --from <start> --to <end>` on each scene before moving on.

**Repair.** The first full `bayaan check` reported DRIFT with 7 windows above 0.35. The worst, 23–25 s at 0.69, said
"reference cut at 23.20 s has no matching cut in the render". Zooming showed why:

```bash
bayaan zoom ~/refs/livingbridge.mp4 --from 23 --to 23.8 --fps 15
```

In the reference, a full grid of dots is on screen from the first frame after the cut; the recreation grew the dots
from zero, so nothing changed at the cut. After fixing that and three more ranges (each found the same way and
verified with `bayaan diff`), `check` exited 0 with the worst window at 0.342. The example README lists all four
fixes and the before/after numbers.

**Checkpoint and improvise.**

```bash
git add -A && git commit -m "checkpoint: livingbridge 1:1 recreation before improvisation"
```

The improvisation then moved the project to 60 fps and replaced the finale. `check` still works after an fps
change because it compares by time, not by frame number.

A footage-heavy counterpart, [`examples/cafe-photo-montage`](../examples/cafe-photo-montage/), shows 8 fps analysis
for fast cuts and a 0.10 s cut fix found by zooming.

## Choosing fps

| Command | Default | When to change |
|---|---|---|
| `analyze --fps` | 4 | 8 to 12 for fast-cut edits (cuts under ~0.5 s apart, kinetic type on every beat); 1 for a quick extra pass |
| `analyze --scene-threshold` | 0.3 | Lower (0.2) when obvious cuts are missing, e.g. black to black; raise (0.4) when a continuous zoom or flash shows up as many cuts |
| `zoom --fps` | 30 | 60 for 60 fps references or very fast motion; lower (15) for longer ranges. Keep ranges 0.5 to 3 s. |
| `diff --fps` | 10 | Keep the same value across re-runs so output folders and numbers stay comparable |
| `check --fps` | 4 | Rarely; the defaults were calibrated together with `--window 2` |

Analyze frames are for layout, type and content. Do not read fine motion from them; that is what `zoom` is for.

## The repair loop

Run from the Remotion project root. Without `--render`, `check` and `diff` render the needed frames from the
project themselves.

1. `bayaan check`. Exit 0: every 2 s window is under 0.35. Exit 3: open `.bayaan/diffs/check/report.md`.
2. Take the **worst window only**: its range, main component and hints.
3. Zoom the reference over it (the report's `next:` line has the command), and look at `motion-sheet.jpg`,
   `diff-strip.jpg` and the energy curve in `meta.json`.
4. `bayaan diff --from <s> --to <s>` and open the `grid-NN.jpg` side-by-sides (reference left, render right).
   For frame-by-frame comparison with the zoom frames, `bayaan render-range --from <s> --to <s> --fps 30`.
5. Name one concrete mismatch ("cut at 6.87 s is 0.40 s late") before changing code.
6. If all later cuts should move, preview a [ripple edit](cli-reference.md#bayaan-timeline-retime):
   `bayaan timeline retime --scene scene01 --frames 105 --dry-run --json`. Use the new scene length, not a
   delta. Review the total length and audio, then rerun without `--dry-run`. If later cuts are already
   correct, preview a [roll edit](cli-reference.md#bayaan-timeline-roll) instead:
   `bayaan timeline roll --from-frame 102 --to-frame 90 --dry-run --json`. Check both scene IDs and
   confirm the total stays fixed before applying. Fix animation timing in the scene component.
   Never edit `refRange`: it is the reference truth.
7. `bayaan diff --from <s> --to <s>` again. Under 0.3: back to step 1 for the next window.

Fix cut timing before motion. Fix one range at a time and re-run `check` after each, since a
ripple edit moves every later cut. Regenerate any saved `--render` before comparing it again.

## Reading report.md

`diff` writes `.bayaan/diffs/<from>-<to>@<fps>/report.md`; `check` writes `.bayaan/diffs/check/report.md`. Both
have a `metrics.json` with the same data.

- **Verdict:** OK (at or under `--threshold`) or DRIFT (above it, exit 3), with the biggest contributor and top
  issue. A `note:` line flags a render whose length differs from the reference; fix that first.
- **Components** (each 0 = identical structure, 1 = fully different):

  | Component | Weight | High score usually means | Typical fix |
  |---|---|---|---|
  | cuts | 0.4 | A cut is late, early, missing or extra | `durationInFrames` in `timeline.ts`; add or merge scenes |
  | motion | 0.4 | Something moves when it should hold (or the reverse), or runs too fast or slow | Animation duration, easing, start offset |
  | luma | 0.1 | Brightness changes (flashes, fades) do not line up | Fade or flash timing |
  | palette | 0.05 | Colour changes happen at different times | Background swap timing |
  | ssim | 0.05 | Pixels differ | Usually nothing: your content differs on purpose |

- **Worst sub-windows / worst windows:** ranked, with per-component scores. In `check`, each window has hints and
  `next:` zoom and diff commands, plus a roll preview when an isolated cut maps to an editable scene boundary.
- **Hints:** concrete and numeric, for example "Cut at 6.87s in reference is 0.40s late in render (render cut at
  7.27s)", "Render has much less motion 6.10–6.90s", "Render is darker 2.0–3.5s".
- **Cuts table:** reference and render cut times, offset (`+` = render late) and status (matched, missing, extra).
  Offsets up to 0.04 s cost nothing; 0.5 s or more counts as fully wrong.
- **Images:** `grid-NN.jpg` side-by-sides (`diff` only).

The installed `bayaan-repair-loop` skill includes a field-by-field reference (`references/report-fields.md`).

## Footage-heavy references

Recreations built on different footage (photos, continuous zooms, grain, colour vs black and white) have a higher
drift baseline: about 0.15 to 0.35 per window, against under 0.15 for motion-graphics recreations. The `check`
threshold (0.35) sits just above the noisiest accepted recreation in the [calibration](calibration.md), so on such
projects `check` may barely pass, or exit 3 even when timing is right, and a small real shift may stay under it.

On footage-heavy projects, use the ranking rather than the exit code. Keep fixing while the worst windows show cut or
motion hints; stop when the cuts table is matched within about 0.04 s and what remains is luma, palette or SSIM. For
a stricter local gate, run `bayaan diff --from <s> --to <s> --threshold <score>` with a threshold just above that
range's clean baseline.

## Checkpoint and improvise

Before committing, check `git status`: no reference video, frames, contact sheet, zoom/diff/render output or
`public/audio/reference.*` should be staged. `bayaan init` and the `bayaan new` scaffold add `.gitignore` entries for
all of these except the reference video itself; add its path yourself. Commit `.bayaan/style-spec.md`,
`.bayaan/brief.md` and the small reference JSON files with the checkpoint.

Then branch and improvise: brand copy, assets, music, extra scenes, cutdowns. While the timeline stays 1:1,
`bayaan check` still catches accidental timing drift. Once you change timing on purpose, `check` no longer applies
to those ranges: v1 compares on a shared 1:1 timeline only.

## Copyright and ethics

- **Inspiration, not copies.** Take pacing, cuts and motion from the reference. Never its footage, frames, logos,
  copy or characters. Do not riff on its copy by swapping a word.
- **Keep reference media local.** Never commit, upload or redistribute the reference video, its frames, contact
  sheet, zoom output or extracted audio. Bayaan never uploads anything; it runs entirely on your machine.
- **Swap the audio.** `bayaan new` wires the reference audio in as a timing guide only. Replace it with music you
  have a license for before any render leaves your machine.
- **Credit when you share the process.** The examples describe their references in words and credit the studios.
- Whether a given reference may be used even as inspiration is your responsibility. See
  [licensing](licensing.md#reference-media).

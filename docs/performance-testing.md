# Performance and evaluation

Evaluating whether Bayaan is "actually good" requires testing three distinct layers:

1. **Signal & Calibration Accuracy** — Do `analyze`, `check`, and `diff` reliably separate real timing/motion bugs from intentional brand and content changes?
2. **Runtime & Resource Performance** — Is the iterative CLI loop (`analyze` → `check` → `zoom` → `diff`) fast and lightweight enough for repeated agent and developer use?
3. **End-to-End Agent Workflow Efficacy** — Does an agent using Bayaan and its skills complete more acceptable edits within budget?

## What runs on a PR

The [Editing evaluation job](../.github/workflows/ci.yml) builds the PR's actual base SHA
and prospective merge commit from separate lockfiles on Linux/Node 22. One copy of the
[replay suite](../packages/cli/evals/replay.mjs) generates the inputs once and exercises
both CLIs with the same bundled media tools and separate output directories. Changes to the
suite also run the previous suite against the candidate, if available. No editable score
snapshot, model, private footage, write token or browser is needed. Main and manual CI runs
without a PR are candidate-only, not comparisons.

- **Required:** detect the two known cut frames and scaffold the correct length; rank the
  shifted interval first; accept new copy; identify motion in the delayed wipe; patch the
  correct region and verify all 300 decoded frames; avoid a false alarm after repair; keep the
  video payload intact and produce full-length, measurable audio after remux. Meet −14 ± 1.5
  LUFS and a −1 dBTP ceiling on the transient-heavy AAC export from the
  [issue #25](https://github.com/saqib40/bayaan/issues/25) regression. Retime the montage
  and verify the saved timeline and rebuilt audio as described below.
- **Required montage controls:** `check` must report the first cut at 3.00 → 3.40 s
  (+12 frames at 30 fps), flag drift and lead with a cut hint. The second cut must stay at
  6.00 s. On the aligned montage it must match both cuts with zero offset and no drift.
  An empty cut list fails both cases.
- **Advisory:** elapsed CLI time and normalized JSON bytes. These are not agent token counts,
  editing time or evidence of a better video.

Read the Actions job summary and download `editing-evaluation` for per-case evidence,
revisions and call timings. Reports survive failed replay checks; setup failures may only have
logs. A candidate miss on a required case fails CI even if the base also misses. A fix means a
specific miss became a pass under the same rules. Unchanged passes mean no detected regression,
not improvement. A crashed CLI, incompatible suite or inconsistent repeat is inconclusive and
fails the job. Make `Editing evaluation` a required check in repository rules to enforce merging.

### Roll edit, ripple edit and unsupported builds

The [timeline replay](../packages/cli/evals/ripple.mjs) pairs the delayed montage with
a 300-frame project whose first scene ends at frame 102. Three required checks exercise
the repair without shifting the correctly timed second cut:

- `roll/preview` requires `check` to suggest a dry run from frame 102 to 90. The replay
  invokes known arguments (never shell output), checks that the preview leaves the timeline
  and audio untouched, and compares the preview with the applied result.
- `roll/timeline` independently parses the saved timeline. The scenes must start at 0, 90
  and 180, the intro act must end at 90, and the total, beats and reference ranges must not move.
- `roll/audio` decodes the stems and mix. Music must fill samples `[144000, 288000)`
  starting on a zero crossing. The pop still starts at 288000. All three files must run
  for 480,000 samples per channel at 48 kHz and the mix must match its stems.

The [ripple replay](../packages/cli/evals/ripple.mjs) adds a local copy of the synthetic
pulse track and an audio recipe to the generated 30 fps montage. It runs
`bayaan timeline retime --project project --scene scene01 --frames 105 --json` once, without
a separate audio build. Two required checks inspect the files independently of the response:

- `ripple/timeline` reads `src/timeline.ts` without executing it. The original 300 frames
  become 315, with scene starts at 0, 105 and 195 and lengths of 105, 90 and 120. The
  original IDs, reference metadata, beats and source ranges (0–3, 3–6, 6–10 seconds) stay intact.
- `ripple/audio` decodes the WAVs. Each stem and the mix must cover 504,000 samples at
  48 kHz (10.5 seconds). Music fills scene02, samples `[168000, 312000)` starting on a zero
  crossing. A 100 ms pop starts at sample 312000 in scene03. The mix must match the stems.

An older CLI reporting `unknown command 'timeline'` or, for the roll command only,
`unknown command 'roll'` (exit 1, empty stdout) records the affected checks as required
misses with `unsupported: true` in the report. An unsupported candidate still fails.
If the candidate passes, the summary reports `added` rather than `fixed` for this new
capability. Other command errors still invalidate the run. Advisory totals include
the rejected call on the old build and the full edit and audio rebuild on the new one;
they cannot establish a speedup or slowdown. Compare matching calls in `report.json`
separately and report retime latency only for builds that support it.

## Local comparison and release evidence

Run `npm run eval:test` to check the grader against positive and negative controls. Run
`npm run eval` to build and exercise the current checkout. For paired results, use a clean,
separately built base checkout. For example, from the repository root with a current `origin/main`:

```bash
git worktree add --detach .worktrees/eval-base origin/main
npm --prefix .worktrees/eval-base ci --ignore-scripts
npm --prefix .worktrees/eval-base run build
npm run eval -- --base .worktrees/eval-base --repeat 3
git worktree remove .worktrees/eval-base
```

The default output is `.test-tmp/evaluation/report.json`. Use `--out <directory>` to retain
multiple reports. `--repeat` takes 1–20; above one it warms up both arms, alternates execution
order and reports medians and ranges. Run on an otherwise idle machine. Revisions refer to
Git HEADs, not uncommitted changes; use clean builds for published comparisons.

For a release, repeat with the last compatible release tag in place of `origin/main`. Archive
the JSON with the release review, note which scenarios changed, and list observations still
missing. Preserve the protocol version and compare like for like. If the earlier CLI lacks a
command, test the common workflow separately; record new capabilities as new coverage, not as
a measured improvement over an execution failure. Keep real-media calibration local.

The matrices below are broader research targets, not claims of current CI coverage.

---

## Pillar 1: Signal & Calibration Accuracy

[Drift calibration](calibration.md) currently rests on two real pairs (`rip`, `droste`), three ffmpeg-perturbed variants, and one synthetic fixture. Expanding coverage tests the known failure modes of v1 heuristics.

### Test Corpus Matrix

| Category | Scenario | Expected Outcome |
|---|---|---|
| **Motion graphics (clean)** | Different palette/shapes/copy, identical cut times and motion cadence | `check` exits `0`; whole-video score `≤ 0.15`; all cuts matched at `0.00s` |
| **Footage-heavy (clean)** | Different footage/photos, B&W vs color, grain | `check` exits `0` or low timing-only error; cuts matched within `0.04s` |
| **Cross-FPS & Cross-Res** | `30 fps` ref vs `60 fps` render; `720x1280` vs `1080x1920` | `check` exits `0`; matched cuts unaffected by fps/resolution |
| **Cut shifts (small/medium)** | `+0.15s` and `+0.40s` delay on a single cut or downstream timeline | `check` exits `3`; affected window ranks #1; `diff` cut hint names direction and offset (`±0.05s`) |
| **Speed warp** | `1.2x` and `1.5x` section speedups | `check` exits `3`; affected and shifted downstream windows flagged |
| **Easing / rhythm mismatch** | Identical cut timestamps, but constant/linear motion vs stepped/bursty motion | `check` exits `3` with `motion` as main component |
| **Weak same-color cuts** | Cuts on matching dark/same-color backgrounds | Document recall gap at `--scene-threshold 0.3` vs `0.2` |
| **Audio beat detection** | Synthetic `120 BPM` pulse track and real music/voice mixes | `analyze` estimates BPM within `±2%` on clear percussion tracks; record failure modes on ambient/speech |

### Metrics & Acceptance Gates

- **Cut Detection F1 & Offset MAE**: ≥ 0.90 F1 on hard cuts; offset MAE ≤ 0.04s.
- **Fault Separability**: Clean recreations score below threshold; faulted variants rank the broken window in **Top-1** (single fault) or **Top-3** (multiple faults).
- **Hint Precision**: `findHints` reports the true primary cause (`cut` vs `motion`) and accurate offset sign/magnitude.

---

## Pillar 2: Runtime & Resource Performance

Because `bayaan-repair-loop` runs `check`, `zoom`, and `diff` repeatedly during a single video project, latency and disk growth directly impact the loop.

### Scaling Matrix

Benchmark across:
- **Durations**: `5s`, `15s`, `60s`, `180s`
- **Resolutions / FPS**: `320x180@30` (synthetic micro-check), `1280x720@30`, `1920x1080@60`
- **Modes**: `--render <mp4>` (pure ffmpeg + Node path) vs live Remotion project (`render-range`)
- **Binaries**: bundled `ffmpeg 4.1` (`@ffmpeg-installer/ffmpeg`) vs system `ffmpeg`

### Hotspots Tracked

1. **`bayaan analyze` stage breakdown**: `probeMedia`, `extractFrames`, `detectScenes`, `detectBeats`, `sampleFrames`, and `buildContactSheet` currently run sequentially across separate ffmpeg invocations.
2. **`bayaan check` / `bayaan diff` (`--render`)**: Single-pass `extractSignals` (`ffmpeg`) vs Node-side `buildSeries` (`Float32Array` allocations + `dominantColors` per sample bucket) and `scoreWindow`.
3. **Remotion `clipFromProject` overhead**: Chrome Headless Shell startup + `remotion render --sequence` + JPG staging copy + `mpeg4` re-encode + signal re-decode.
4. **`.bayaan/` disk footprint & Node RSS**: `bench` samples Node RSS after operations. Its maximum sample is not continuous peak memory and excludes child processes.

### Target Budgets (1080p Baseline)

| Operation | Target Wall Time | Peak Node RSS |
|---|---|---|
| `bayaan check --render` (`15s @ 30fps`) | `< 1.5s` | `< 256 MB` |
| `bayaan check --render` (`60s @ 30fps`) | `< 4.0s` | `< 256 MB` |
| `bayaan diff --render` (`2s @ 10fps`) | `< 1.0s` | `< 256 MB` |
| `bayaan zoom` (`2s @ 30fps`) | `< 1.5s` | `< 256 MB` |
| `bayaan analyze` (`60s @ 30fps`, `4 fps`) | `< 10.0s` | `< 256 MB` |

---

## Pillar 3: End-to-End Agent Workflow Evaluation

Follow the [manual experiment protocol](agent-experiments.md) for the three frozen briefs,
independent grader, blind rubric, plain/base/candidate arms and per-attempt records.
Never use `check` alone as a completion gate: the [cafe example](../examples/cafe-photo-montage/README.md)
passed with a short render and later improved a cut while worsening its aggregate score.

---

## Running Phase 1 & Phase 2 Locally

Phase 1 provides automated synthetic calibration tests and a reproducible runtime benchmark script with no external reference media required:

```bash
# Synthetic signal accuracy & edge-case tests (runs with the standard suite)
npm test

# Runtime & scaling benchmark suite (builds CLI first, prints Markdown table)
npm run bench

# Machine-readable JSON benchmark output
npm run bench --workspace bayaan -- --json
```

Phase 2 evaluates real reference/render pairs from a local corpus directory (defaulting to `../nayaab-ads`, keeping all reference media outside this repository):

```bash
# Full real-corpus calibration + injected fault perturbations + threshold sweep
npm run bench:corpus

# Quick clean-pairs pass only, or custom corpus path
npm run bench:corpus --workspace bayaan -- --quick --corpus /path/to/nayaab-ads
```

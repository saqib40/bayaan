# Performance & Evaluation Plan

Evaluating whether Bayaan is "actually good" requires testing three distinct layers:

1. **Signal & Calibration Accuracy** — Do `analyze`, `check`, and `diff` reliably separate real timing/motion bugs from intentional brand and content changes?
2. **Runtime & Resource Performance** — Is the iterative CLI loop (`analyze` → `check` → `zoom` → `diff`) fast and lightweight enough for repeated agent and developer use?
3. **End-to-End Agent Workflow Efficacy** — Does Bayaan + its skills produce better Remotion videos faster (and with fewer wasted cycles) than an agent working without Bayaan?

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
4. **`.bayaan/` disk footprint & Node RSS**: Peak resident set size and cumulative artifacts written across multi-iteration repair loops.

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

### A. Repair-Loop Convergence Benchmark

Start from broken Remotion checkpoints (such as the initial ports documented in [`examples/nayaab-brand-launch`](../examples/nayaab-brand-launch/README.md) and [`examples/cafe-photo-montage`](../examples/cafe-photo-montage/README.md), plus 3–5 seeded timing/easing/cut defects). Run an agent using the `bayaan-repair-loop` skill and measure:

- **Pass rate**: % of runs reaching `bayaan check` exit `0` (or all cuts `≤ 0.04s` for footage-heavy references).
- **Efficiency**: repair iterations, tool calls, tokens, and wall-clock minutes to converge.
- **Regression rate**: how often fixing one range introduces drift in later ranges.

### B. Head-to-Head A/B Bake-Off (Bayaan vs Baseline)

Run the same coding agent on 3 reference types (motion graphics, kinetic typography, photo montage) with identical briefs:
- **Control**: Agent + `remotion-best-practices` + raw `ffmpeg` (no Bayaan CLI or skills)
- **Treatment**: Agent + Bayaan CLI + Bayaan skills (`bayaan-workflow`, `bayaan-analyze`, `bayaan-repair-loop`, `bayaan-brand-remap`)

Compare using:
1. **Objective timing fidelity**: post-hoc `bayaan check` score, matched cut %, max cut offset on both Control and Treatment renders.
2. **Blind human rubric (1–5 per dimension)**:
   - Pacing & beat alignment
   - Motion & easing fidelity
   - Visual polish & brand cohesion
   - Copyright hygiene (zero leaked reference copy, assets, or audio)
3. **Cost**: total tokens, wall-clock time, and failed ffmpeg/render retries.

---

## Running Phase 1 & Phase 2 Locally

Phase 1 provides automated synthetic calibration tests and a reproducible runtime benchmark script with no external reference media required:

```bash
# Synthetic signal accuracy & edge-case tests (runs with the standard suite)
npm test

# Runtime & scaling benchmark suite (builds CLI first, prints Markdown table)
npm run bench

# Machine-readable JSON benchmark output + custom durations/sizes
npm run bench -- --json
```

Phase 2 evaluates real reference/render pairs from a local corpus directory (defaulting to `../nayaab-ads`, keeping all reference media outside this repository):

```bash
# Full real-corpus calibration + injected fault perturbations + threshold sweep
npm run bench:corpus

# Quick clean-pairs pass only, or custom corpus path
npm run bench:corpus -- --quick --corpus /path/to/nayaab-ads
```

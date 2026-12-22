# Drift calibration

Numbers behind the default weights and thresholds of `bayaan diff` and `bayaan check`
(`packages/cli/src/diff/metrics.ts`). Media are not part of this repository: the pairs live in the author's
`nayaab-ads` repository, and the broken variants were generated from them with ffmpeg for this
calibration only.

## Chosen defaults

| Setting | Value |
|---|---|
| Weights | cuts 0.40 · motion 0.40 · luma rhythm 0.10 · palette rhythm 0.05 · SSIM 0.05 |
| `diff` threshold (range score, default 10 fps) | 0.30 |
| `check` threshold (any window; 2 s windows, 1 s step, 4 fps) | 0.35 |
| Cut detection | prominence ≥ 0.30 is a cut, ≥ 0.15 only confirms one; match tolerance 0.75 s; offset penalty 0 at ≤ 0.04 s, 1 at ≥ 0.5 s |

For `check` and `diff`, cut prominence is relative to the median of up to four non-repeated
frames on either side. Short duplicate runs are skipped, but a run of scene scores ≤ 0.01
spanning at least 0.25 s ends the search in that direction. Otherwise the next cut in a
still-image montage can become the entire baseline and cancel the first one. This uses
decoded timestamps, not the coarse sampling FPS. The historical calibration results below
predate this change; the [PR replay](performance-testing.md) checks static holds separately.

Why these weights:

- Cuts and motion are the timing signals the repair loop is about, and they separate good from broken
  recreations on both pairs. Motion is scored on `log2(1 + energy)` so a static vs moving mismatch counts
  more than busier footage.
- Luma and palette are scored as *rhythm* (correlation of levels and of changes), not absolute values: the
  recreations change brightness and colour on purpose (the droste reference is black-and-white, the
  recreation is colour). Their weight is small because they stay noisy on footage with different content.
- SSIM is near 0.9 "drift" on footage recreations even when timing is right (mean SSIM ≈ 0.12), so it is
  reported but only lightly weighted.

## Pairs

| Pair | Reference | Render | Notes |
|---|---|---|---|
| rip | `chayoos/let it rip.mp4` (720×1280, 30 fps, 15.32 s) | `chayoos/remotion-video/out/chayoos-let-it-rip.mp4` (1080×1920, 30 fps, 15.21 s) | Motion-graphics recreation, hard cuts |
| droste | `chayoos-2/Un revelado…mp4` (1080×716, 30 fps, 13.72 s) | `chayoos-2/chaayos-droste-recreation.mp4` (1080×716, 30 fps, 13.61 s) | Footage recreation: continuous droste zoom, B&W reference vs colour render, duplicated frames in the reference |
| rip-shift | rip reference | rip render with everything from 6.0 s delayed 0.4 s (0.4 s freeze at 6.0 s) | Broken from 6 s on |
| rip-speed | rip reference | rip render with 8.0–9.2 s played at 1.5× (everything after is 0.4 s early) | Broken from 8 s on |
| droste-shift | droste reference | droste render with everything from 5.0 s delayed 0.4 s | Broken from 5 s on |
| identical | rip reference | rip reference | Sanity check |

## `bayaan check` (defaults)

Window scores by start second (2 s windows; the last window is aligned to the end).

| Pair | Exit | Max window | Whole video | Windows > 0.35 | Top 3 windows |
|---|---|---|---|---|---|
| rip | 0 | 0.146 | 0.099 | 0/15 | 13–15 (0.146), 11–13 (0.143), 1–3 (0.108) |
| rip-shift | 3 | 0.814 | 0.356 | 9/15 | 10–12 (0.814), 13–15 (0.777), 7–9 (0.719) |
| rip-speed | 3 | 0.740 | 0.183 | 2/15 | 12–14 (0.740), 9–11 (0.333), 7–9 (0.184) |
| droste | 0 | 0.345 | 0.223 | 0/13 | 2–4 (0.345), 8–10 (0.275), 10–12 (0.239) |
| droste-shift | 3 | 0.377 | 0.277 | 1/13 | 11.8–13.6 (0.377), 2–4 (0.345), 6–8 (0.279) |
| identical | 0 | 0.000 | 0.000 | 0/15 | — |

Per-window scores:

| Pair | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | end |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| rip | 0.10 | 0.11 | 0.08 | 0.05 | 0.09 | 0.10 | 0.06 | 0.06 | 0.08 | 0.07 | 0.08 | 0.14 | 0.13 | 0.15 | 0.12 |
| rip-shift | 0.10 | 0.11 | 0.08 | 0.05 | 0.09 | **0.34** | **0.67** | **0.72** | **0.40** | **0.41** | **0.81** | **0.77** | **0.76** | **0.78** | **0.75** |
| rip-speed | 0.10 | 0.11 | 0.08 | 0.05 | 0.09 | 0.10 | 0.07 | **0.18** | **0.29** | **0.33** | **0.23** | **0.43** | **0.74** | **0.25** | **0.20** |
| droste | 0.19 | 0.28 | 0.34 | 0.32 | 0.15 | 0.16 | 0.20 | 0.20 | 0.28 | 0.26 | 0.24 | 0.23 | 0.18 | — | — |
| droste-shift | 0.19 | 0.28 | 0.34 | 0.32 | **0.23** | **0.24** | **0.28** | **0.26** | **0.23** | **0.25** | **0.29** | **0.30** | **0.38** | — | — |

Bold = window overlaps the broken range. Cut matching on rip: 11/11 reference cuts matched at 0 offset
except one 0.1 s pair (13.13 / 13.03); on rip-shift the injected delay is reported as
"Cut at 6.87s in reference is 0.40s late in render". A whole check takes ≈0.8–0.95 s per pair (one ffmpeg
pass per video, not per window).

## `bayaan diff` (defaults: 10 fps)

| Pair | Range | Exit | Score | cuts | motion | luma | palette | ssim |
|---|---|---|---|---|---|---|---|---|
| rip | 1–3 | 0 | 0.117 | 0.00 | 0.15 | 0.07 | 0.50 | 0.51 |
| rip | 6–8 | 0 | 0.056 | 0.00 | 0.09 | 0.02 | 0.00 | 0.35 |
| rip | 10–12 | 0 | 0.086 | 0.00 | 0.18 | 0.01 | 0.00 | 0.26 |
| rip | 0–15 | 0 | 0.118 | 0.01 | 0.21 | 0.05 | 0.19 | 0.29 |
| rip-shift | 6–8 | 3 | 0.694 | 0.78 | 0.79 | 0.42 | 0.00 | 0.45 |
| rip-shift | 10–12 | 3 | 0.772 | 1.00 | 0.77 | 0.52 | 0.00 | 0.27 |
| rip-speed | 8–10 | 3 | 0.354 | 0.00 | 0.79 | 0.26 | 0.00 | 0.21 |
| rip-speed | 12–14 | 3 | 0.752 | 0.93 | 0.81 | 0.46 | 0.00 | 0.27 |
| droste | 2–4 | 0 | 0.295 | 0.00 | 0.40 | 0.61 | 0.60 | 0.88 |
| droste | 8–10 | 0 | 0.241 | 0.00 | 0.28 | 0.55 | 0.53 | 0.92 |
| droste | 0–13.6 | 0 | 0.222 | 0.00 | 0.27 | 0.45 | 0.48 | 0.88 |
| droste-shift | 5–7 | 3 | 0.322 | 0.00 | 0.55 | 0.26 | 0.61 | 0.88 |
| droste-shift | 11.5–13.5 | 3 | 0.384 | 0.00 | 0.62 | 0.64 | 0.57 | 0.89 |
| identical | 4–6 | 0 | 0.000 | 0 | 0 | 0 | 0 | 0 |

## Synthetic fixture (integration test)

8 s reference with cuts at 2, 4, 6 s; render with the 4 s cut 0.5 s late and 6–7 s frozen:
`check` windows 0:0.00 1:0.00 2:0.00 3:0.65 4:0.73 5:0.31 6:0.43 (exit 3); `diff 3–5` = 0.632 with
the cut reported at +0.50 s; `diff 5.5–7.5` = 0.466 with "much less motion 6.10–6.90 s".

## Reading the numbers

- Motion-graphics recreations (rip) sit at ≤ 0.15 everywhere; any real timing break (0.4 s shift or a
  1.5× section) pushes the affected windows to 0.33–0.81, and the broken range ranks first.
- Footage recreations (droste) have a higher baseline (0.15–0.35) because the footage, colour and grain
  differ. A 0.4 s shift raises the affected windows by 0.05–0.20 and the worst broken window still ranks
  first, but only the strongest crosses 0.35. For such projects rely on the ranking, or lower `--threshold`
  per range in `diff` after a clean baseline `check`.
- Thresholds sit just above the worst clean window of the noisiest accepted recreation (droste 0.345 for
  `check`, 0.295 for `diff`), so accepted recreations pass and the agent is not sent chasing noise.

## Reproducing

```bash
bayaan check --ref <reference.mp4> --render <render.mp4>          # whole video
bayaan diff --ref <reference.mp4> --render <render.mp4> --from 6 --to 8
# broken variant used above (shift everything from 6 s by 0.4 s):
ffmpeg -i render.mp4 -filter_complex "[0:v]split[x][y];[x]trim=0:6,setpts=PTS-STARTPTS[a];[y]trim=start=6,setpts=PTS-STARTPTS,tpad=start_duration=0.4:start_mode=clone[b];[a][b]concat=n=2:v=1:a=0" shift.mp4
```

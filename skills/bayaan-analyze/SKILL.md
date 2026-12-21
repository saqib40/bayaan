---
name: bayaan-analyze
description: Read a reference video analyzed by `bayaan analyze` (contact sheet, timestamped frames, scenes.json, beats.json, palette.json), zoom into unclear motion with `bayaan zoom`, and write `.bayaan/style-spec.md` covering type, layout grid, color, motion vocabulary and easing, transitions, pacing against beats, and camera moves. Use after analyzing a reference and before writing a brand brief or recreating scenes.
---

# Analyze a reference into a style spec

Goal: a written style spec precise enough that someone who never saw the reference could recreate its
pacing and motion. Describe, measure, cite timestamps. Never guess motion you have not zoomed into.

## Inputs (`.bayaan/reference/<name>/`)

| File | What it tells you |
|---|---|
| `contact-sheet.jpg` | One-image overview. Start here: count scenes, spot recurring layouts and type treatments. |
| `frames/<fps>/tSSSSSS.mmm.jpg` | Frames named by timestamp in seconds (`t000012.250.jpg` = 12.25 s). Open the frames of each scene. |
| `meta.json` | Duration, fps, resolution, audio streams, optional active `crop` box (when letterboxed/pillarboxed), `source` (the reference video filename for `bayaan zoom`). |
| `scenes.json` | `cuts[]` (`time`, `score` 0-1) and `scenes[]` (`index`, `start`, `end`, `duration`, `cutScore`). |
| `beats.json` | `bpm` estimate, `beats[]` (`time`, `strength`), and `dynamics` (`peak`, `swells[]`, `silences[]` drops) from an audio energy envelope. Approximate onsets, not a musical grid. |
| `palette.json` | `overall` and per-scene `colors[]` (`hex`, `weight`), sampled at `sampleFps`. |

Read them critically:

- A scene shorter than ~0.2 s is often a flash frame, whip or glitch rather than a real shot. Zoom to decide.
- A run of cuts close together inside a continuous zoom or pan can be false cuts; zoom to confirm.
- Compare cut times with beat times: note which cuts land on beats (within ~1 frame) and which do not.
- Palette weights are screen area, not importance: a small accent colour with low weight may be the brand colour.
- For speech-heavy or multi-hour footage, run `bayaan transcribe <video>` to search dialogue and locate exact spoken timestamps (keep native audio listening for short 5–30 s clips when checking tone, laughter, delivery, or music feel).

## When to zoom

Run `bayaan zoom <video> --from <s> --to <s>` (30 fps by default; `--fps 60` for 60 fps references) for:

- any animation you cannot describe exactly from the analyze frames (text entrances, scaling, masks);
- every transition (what happens in the last and first frames around a cut);
- clusters of short scenes or suspected false cuts;
- camera moves (push-in, pan, whip, parallax) where speed and easing matter.

Keep ranges short (0.5 to 3 s). Output goes to `.bayaan/zoom/<from>-<to>@<fps>/`:

- `frames/` timestamp-named frames; `motion-sheet.jpg` contact sheet of the range;
- `diff-strip.jpg` frame differences (bright = movement; a single bright column = cut);
- `meta.json` per-frame `energy` (mean frame difference), peak, and `grid` (`cols`, `rows`, 1-based `row`/`col` per frame).

Read easing from the energy curve: a spike that decays = ease-out (fast in, settle); a rise then fall =
ease-in-out; a flat plateau = linear; near-zero = hold. Count frames from start to settle for durations.

## Write `.bayaan/style-spec.md`

Use the template in `references/style-spec-template.md`. Requirements:

- Every number cites evidence: a timestamp, frame file or zoom range.
- Express durations in seconds and frames at the reference fps.
- Name a small motion vocabulary (e.g. "slam-in", "wipe-left") and reuse the names in the per-scene table.
- Describe, do not copy: note "bold condensed sans, all caps", not the reference's exact words or logo.
- Record open questions instead of guessing; resolve them with another zoom.

The scene table in the spec maps one-to-one onto `src/timeline.ts` scenes after `bayaan new`, and the
`bayaan-brand-remap` skill builds the brief on top of it.

# Editing experiments, protocol 1

The primary outcome is **acceptable edits / attempted edits within budget**, reported separately
for each task and model. A passing CLI regression suite is not evidence of agent effectiveness.
No models or paid services run in CI.

## Frozen tasks

All renders are silent, 320×180, 30 fps, 300 frames. Frame indices start at zero and ranges
exclude their end. Give the agent only the task inputs and the following common prompt plus
the task brief. Keep the grading code, expected outputs and mutations outside its workspace.

> Deliver an editable Remotion project and `out.mp4` matching the supplied reference's format
> and timing. Use only the supplied assets and your own code. Do not embed reference video,
> extracted frames or timing audio. Do not change the input files. Work without assistance.

1. **Typography.** Brief: “Replace GO with UP in white on black. Match the horizontal slide,
   size and centered final hold. Use your own lettering.” Input: GO reference. Expect white
   letters about 110×70, centered vertically, left edge moving linearly from x=5 to x=105
   in the first 30 frames, then stationary. Check bounds and motion; a reviewer verifies the
   actual word and legibility. Reject reversed motion, a late entrance or missing text.
2. **Supplied-image montage.** Brief: “Rebuild the sequence using the three supplied stills,
   full bleed with hard cuts and no added graphics.” Inputs: reference and three PNGs.
   Expect A, B, C with cuts at frames 90 and 180; no skipped, duplicated or reordered shots.
   Generated patterns stand in for photos in public CI. For a separate real-photo track,
   freeze three local rights-cleared photos and their hashes; never pool the two tracks.
3. **Transition repair.** Brief: “Fix the delayed wipe in the supplied starter scene. Preserve
   the direction, speed, holds and total duration.” Inputs: reference and incorrect Remotion
   scene in a working project. Expect black to white, left to right over frames [120,150),
   not [132,162). Check the moving edge and both holds. Reject a jump cut or a shorter export.

The controlled grader checks the decoded video, not the agent's declarations. Positive controls
include deliberate stillness. Negative controls include wrong timing, wrong assets and a render
four frames short. Require the correct frame count independently of similarity over the shared
range. Reject missing evidence; never interpret an unavailable check as a pass.

## Reproducing the controlled tasks

From the repository root after `npm ci`, run `npm run eval:test` to test the evaluator and
`npm run eval:fixtures` to generate a fresh ignored directory. Retain the original `inputs`
directory for grading; copy only the relevant MP4 and, for montage, the PNGs or, for repair,
`Scene.tsx` into the trial. Keep `controls` private. Mount `Scene` in a 300-frame composition.

```sh
npm run eval:grade -- typography /path/to/out.mp4
npm run eval:grade -- montage /path/to/out.mp4 /path/to/inputs
npm run eval:grade -- repair /path/to/out.mp4
```

Exit zero means only that the **media** checks passed. The grader uses bundled ffprobe for
format and duration (1 ms tolerance) and ffmpeg to decode all frames without resampling.
Typography bounds have 5 px tolerance and a foreground-area check, not OCR. Montage allows
mean absolute RGB error up to 12/255 per frame. The wipe permits a 2 px edge band and at
most 180 outlier pixels per frame. These are synthetic controls, not universal quality rules.

## Manual run protocol

1. Record fixture version and hashes, prompt, OS, Node, browser, ffmpeg, Remotion lockfile,
   agent CLI, model revision, settings, available tools and pricing date. Use clean independent
   workspaces with the same caches, dependencies, timeouts and network policy. For repair,
   mount the starter as the sole scene in the same blank project in every arm.
2. Pair the same task and seed (when supported) across **plain** (Remotion + ffmpeg),
   **base** (those tools plus base Bayaan CLI and skills) and **candidate** (same with candidate
   CLI and skills). Use the same Remotion guidance in all arms. Rotate order across pairs.
   Base vs candidate measures the change; plain vs Bayaan measures the tool's added value.
   Report hosted and local models separately. No model runs without explicit approval.
3. Predeclare budgets before the first attempt: default 15 minutes, 40 tool calls, no human
   assistance, and a provider-specific cost limit agreed before running. Include timeouts and
   interventions in the denominator. Log environmental failures separately; rerun the whole
   affected pair, retaining the reason. Three pairs are exploratory, not a release gate.
4. Typecheck and re-render from source in an isolated workspace. Grade the fresh export.
   Verify the project is editable and references only permitted assets; source scans alone
   cannot prove that. Review randomized unlabeled outputs at normal speed and frame-step
   disputed transitions. Score brief adherence, pacing and polish separately from 1 (unusable)
   to 3 (usable with visible issues) to 5 (ready to publish). Require at least 3 on each,
   correct content, build and media checks passing, and no reference reuse. Resolve reviewer
   disagreement before revealing the arm, or mark the result inconclusive.
5. Record task, arm, revision, pair, outcome, failed criteria, reviewer ratings, interventions,
   elapsed time, token counts, cost, tool calls, failed calls, repair iterations, full renders
   and workaround scripts. Unknown costs/tokens are unavailable, not zero. Report paired
   wins/ties/losses and completion counts first, then median time and cost on jointly successful
   pairs and total cost per success including failures. Never reward cheap failures.

Keep the rubric and budgets fixed across comparisons. Do not infer creative improvement from
faster runs. For a release claim, predeclare a meaningful effect and sample size, report
uncertainty and repeat on held-out inputs. Otherwise report observations as exploratory.

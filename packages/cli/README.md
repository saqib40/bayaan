# Bayaan

Turn a reference video into your own Remotion video: analyze it, recreate it 1:1 with your coding agent, measure
the drift, repair it, then improvise.

## What it does

Bayaan is a deterministic CLI (no LLM inside) plus a set of agent skills. The CLI does the measuring; your coding
agent (Claude Code, GitHub Copilot, Cursor or OpenCode) does the creative work by following the skills.

- `bayaan analyze` breaks a reference into timestamped frames, cuts, beats, a palette and a contact sheet.
- `bayaan new` scaffolds a Remotion project with the reference's size, fps, duration, cuts, palette and audio
  already wired into `src/timeline.ts` and one scene stub per cut.
- `bayaan check` ranks the time windows where your render drifts from the reference; `bayaan zoom` re-extracts one
  range at high fps so the agent can see the motion; `bayaan diff` verifies a fix on that range.
- `bayaan init` installs the skills that teach your agent this loop.

The reference is inspiration for pacing, cuts and motion. The final video uses your own brand, copy, assets and
music.

## Quickstart

Requires Node.js 20+. Run in an empty folder (or an existing repository) with your reference video next to it:

```bash
npx bayaan init                     # install the agent skills and .gitignore entries
npx bayaan doctor                   # check Node, ffmpeg/ffprobe and Remotion
npx bayaan analyze ref.mp4          # writes .bayaan/reference/ref/
```

Then ask your agent to follow the `bayaan-workflow` skill. It will:

1. Study the frames and write `.bayaan/style-spec.md` and a brand brief in `.bayaan/brief.md`.
2. Scaffold the project: `bayaan new video --from-ref ref`, then `npm install` inside `video/`.
3. Recreate the reference 1:1, scene by scene, in `video/src/scenes/`.
4. Run the repair loop from `video/`: `bayaan check` → `bayaan zoom` the worst window → fix →
   `bayaan diff --from <s> --to <s>` → repeat until `check` exits 0.
5. Commit the 1:1 recreation as a checkpoint.
6. Improvise on top of it: your copy, assets, music, new scenes.

Install globally (`npm install -g bayaan`) to drop the `npx` prefix. Full walkthrough:
[docs/workflow.md](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md).

## Supported agents

`bayaan init` detects the agents in use from project markers (or prompts, or takes `--agents`) and copies the same
skills to each agent's project skills folder.

| Agent | `--agents` value | Skills folder | Detected by |
|---|---|---|---|
| Claude Code | `claude` | `.claude/skills/` | `.claude/`, `CLAUDE.md` |
| GitHub Copilot | `copilot` | `.github/skills/` | `.github/copilot-instructions.md`, `.github/` |
| Cursor (2.4+) | `cursor` | `.cursor/skills/` | `.cursor/`, `.cursorrules` |
| OpenCode | `opencode` | `.opencode/skills/` | `.opencode/`, `opencode.json(c)` |
| Cursor before 2.4 | `cursor-rules` (opt-in) | `.cursor/rules/<name>.mdc` | never auto-detected |

Skills: `bayaan-workflow` (phases and gates), `bayaan-analyze` (style spec), `bayaan-repair-loop` (check → zoom →
fix → diff), `bayaan-brand-remap` (brief). For Remotion code itself they defer to the official
`remotion-best-practices` skill.

## Requirements

- **Node.js 20+.**
- **ffmpeg/ffprobe:** bundled through npm for Windows (x64), macOS (x64, arm64) and Linux (x64, arm64), so no manual
  install is needed. Bayaan uses, in order: `BAYAAN_FFMPEG` / `BAYAAN_FFPROBE`, a system ffmpeg on `PATH` that has
  the required filters, then the bundled binaries. `bayaan doctor` shows which one is in use.
  - The bundled ffmpeg is old (4.1, 2018). Prefer a current system ffmpeg, especially for untrusted media.
  - **Windows on ARM** (native arm64 Node) has no bundled binary: install ffmpeg or set `BAYAAN_FFMPEG` and
    `BAYAAN_FFPROBE`.
  - Do not install with `--omit=optional`: the bundled binaries are optional dependencies.
- **Remotion** is installed by `npm install` inside the project `bayaan new` creates, not with Bayaan.

## Documentation

- [Workflow guide](https://github.com/saqib40/bayaan/blob/main/docs/workflow.md): end to end, with a worked example, report reading and the repair loop.
- [CLI reference](https://github.com/saqib40/bayaan/blob/main/docs/cli-reference.md): every command, option, output and exit code.
- [Licensing](https://github.com/saqib40/bayaan/blob/main/docs/licensing.md): Bayaan, ffmpeg, Remotion and reference media.
- [Drift calibration](https://github.com/saqib40/bayaan/blob/main/docs/calibration.md): how the `diff` and `check` thresholds were chosen.
- [Design](https://github.com/saqib40/bayaan/blob/main/docs/design/bayaan-v1-design.md): v1 scope and decisions.
- [Contributing](https://github.com/saqib40/bayaan/blob/main/CONTRIBUTING.md).

Source and issues: <https://github.com/saqib40/bayaan>.

## Examples

[`examples/`](https://github.com/saqib40/bayaan/tree/main/examples) has two buildable Remotion projects made with this workflow, with the real `check`
results before and after repair:

- [`nayaab-brand-launch`](https://github.com/saqib40/bayaan/tree/main/examples/nayaab-brand-launch): 60 s motion-graphics brand launch.
- [`cafe-photo-montage`](https://github.com/saqib40/bayaan/tree/main/examples/cafe-photo-montage): 15 s vertical photo montage (footage-heavy).

## Licensing

Bayaan is [MIT](LICENSE). The bundled ffmpeg/ffprobe binaries are GPL builds installed as separate npm packages.
Projects generated by `bayaan new` use Remotion, which has its own license: free for individuals and companies of
up to 3 people, a company license otherwise (<https://remotion.dev/license>). Reference videos are third-party
media and your responsibility: keep them local and never publish them. Details: [docs/licensing.md](https://github.com/saqib40/bayaan/blob/main/docs/licensing.md)
and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Status

v0.1, early. The CLI surface is covered by a contract snapshot, but expect changes before 1.0. v1 compares
render and reference on a shared 1:1 timeline only.

## Roadmap

- **Phase 2:** `bayaan make`, a built-in agent for developers without a coding agent (bring your own API key).
- **Phase 3:** a local web UI for non-technical creators.

No hosted service, accounts or telemetry are planned.

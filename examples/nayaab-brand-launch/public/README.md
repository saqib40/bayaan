# public/

Intentionally empty: this example ships no media.

| Supply | Path | Then |
|---|---|---|
| Licensed brand music | `public/audio/music.mp3` | set `music = "audio/music.mp3"` in `src/timeline.ts` |

Fonts come from `@fontsource` packages and the logo is a text lockup (`src/components/Lockup.tsx`), so
nothing else is needed to render.

The reference video and its extracted audio are third-party: keep them outside the repository (re-run
`bayaan analyze <your copy> --name livingbridge` to rebuild `.bayaan/reference/livingbridge/`).

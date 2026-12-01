# README previews

These GIFs are excerpts of the author's rendered Nayaab and Joona projects, not the third-party reference
videos. The projects predate Bayaan and illustrate the Remotion + ffmpeg workflow that inspired it.
They are not evidence of one-command video generation.

Source repository: [nayaab-ads](https://github.com/saqib40/nayaab-ads).
Paths below are within that repository; the source videos are not copied into Bayaan.

| Preview | Render path | Excerpt | Size |
|---|---|---|---|
| [Brand launch](nayaab-brand-launch.gif) | `nayaab-ad-2/out/nayaab-brand-launch.mp4` | 23-29 s | 768 x 432 |
| [Product launch](joona-product-launch.gif) | `joona-ad/out/creative/joona-cut15.mp4` | 0.5-6.5 s | 640 x 360 |
| [Type and particles](nayaab-kinetic-type.gif) | `nayaab-ad-1/out/nayaab-ad.mp4` | 29-35 s | 640 x 360 |

The Joona preview was taken from a local creative render; its rendered video is not tracked in the source
repository. The README links to the project rather than to a nonexistent video download.

## Encoding

Each GIF has 90 frames over six seconds, loops indefinitely, and has no audio.
All three together are under 4 MiB; each is under 2 MiB.
The package README loads them from GitHub, so they do not increase the npm tarball's size.

To regenerate one, substitute the input render, start time, output filename and dimensions:

```bash
ffmpeg -ss 23 -t 6 -i nayaab-brand-launch.mp4 -an -filter_complex \
  "[0:v]fps=15,scale=768:432:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:reserve_transparent=0[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" \
  -loop 0 nayaab-brand-launch.gif
```

In PowerShell, put the command on one line instead of using backslash line continuations.
Do not replace these with third-party reference clips or include reference soundtracks.

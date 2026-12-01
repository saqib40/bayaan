# README previews

These GIFs come from freshly rendered compositions in the author's
[nayaab-ads repository](https://github.com/saqib40/nayaab-ads), rather than standalone reference files.
The projects predate Bayaan and illustrate the Remotion + ffmpeg workflow that inspired it.
They are not evidence of one-command video generation.

Each preview links to a full MP4 committed in that repository's `showcase/videos/` directory.
The [video catalog](https://github.com/saqib40/nayaab-ads/blob/main/showcase/README.md) lists project sources,
composition IDs, dimensions, frame rates, and rendering instructions. Full videos are not copied into Bayaan.

| Preview | Full render in nayaab-ads | Excerpt | GIF fps |
|---|---|---|---|
| [Nayaab brand launch](nayaab-brand-launch.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-brand-launch.mp4) | 23-29 s | 12 |
| [Nayaab type and particles](nayaab-kinetic-type.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/nayaab-type-particles.mp4) | 29-36.4 s, then a 2 s hold | 15 |
| [Joona product launch](joona-product-launch.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/joona-product-launch.mp4) | 8-14 s | 12 |
| [Kerala brand film](kerala-brand-film.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/kerala-brand-film.mp4) | 18-24 s | 12 |
| [Bruness-inspired typography](bruness-inspired.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/bruness-inspired.mp4) | 14-18 s | 12 |
| [Viceland-inspired type](viceland-inspired.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/viceland-inspired.mp4) | 0.8-3.8 s | 12 |
| [Cafe montage](cafe-let-it-rip.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-let-it-rip.mp4) | 6-12 s | 12 |
| [Cafe Droste loop](cafe-droste.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/cafe-droste.mp4) | 2-6 s | 10 |
| [Doraemon: Ginny](doraemon-ad.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad.mp4) | 5.5-9.5 s | 12 |
| [Doraemon: Ankit](doraemon-ad-2.gif) | [MP4](https://github.com/saqib40/nayaab-ads/blob/main/showcase/videos/doraemon-ad-2.mp4) | 5.5-9.5 s | 12 |

The Joona film captures a local creative revision whose source and media changes are not all committed;
the public source does not yet reproduce it exactly.

The Viceland excerpt excludes its deliberate flashing intro and outro. Some full videos still contain fast
cuts or flashing imagery. Project footage, brands, fonts, and music may have separate rights; this gallery
does not grant reuse rights.

## Encoding

All GIFs are silent, loop indefinitely, and fit a 512 x 288 canvas without cropping or stretching.
Portrait and square compositions are letterboxed. Each GIF is under 2 MiB.
The package README loads them from GitHub; GIFs and MP4s remain outside the npm tarball.

To regenerate a standard preview, substitute the input render, start time, duration, and output filename:

```bash
ffmpeg -ss 23 -t 6 -i nayaab-brand-launch.mp4 -an -filter_complex \
  "[0:v]fps=12,scale=512:288:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=512:288:(ow-iw)/2:(oh-ih)/2:color=0x171717,split[a][b];[a]palettegen=max_colors=128:reserve_transparent=0[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" \
  -loop 0 nayaab-brand-launch.gif
```

Photo-heavy previews use Bayer scale 4; Doraemon uses 96 colors. Droste uses 10 fps, 64 colors, and Bayer
scale 5 to reduce bandwidth. In PowerShell, put commands on one line instead of using backslash continuations.

### Holding the four particle points

The crowd has faded by 36.15 s; the four highlighted points and their connecting rays remain until 36.5 s.
The preview runs through the frame at about 36.33 s, then holds it for two seconds before looping:

```bash
ffmpeg -ss 29 -t 7.4 -i nayaab-type-particles.mp4 -an -filter_complex \
  "[0:v]fps=15,scale=512:288:flags=lanczos,tpad=stop_mode=clone:stop_duration=2,split[a][b];[a]palettegen=max_colors=128:reserve_transparent=0[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" \
  -loop 0 nayaab-kinetic-type.gif
```

This makes a 9.4-second, 141-frame GIF, including 30 held frames. Only the preview is extended.
The full 56-second MP4 and the Remotion composition are unchanged.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ResolvedClip, ResolvedEdit } from './schema.js';

export interface OtioExportOptions {
  /** Use relative media URLs instead of file:// absolute URIs (default: false — DaVinci Resolve & Kdenlive prefer file:// URIs). */
  relativePaths?: boolean;
}

interface OtioRationalTime {
  OTIO_SCHEMA: 'RationalTime.1';
  rate: number;
  value: number;
}

interface OtioTimeRange {
  OTIO_SCHEMA: 'TimeRange.1';
  duration: OtioRationalTime;
  start_time: OtioRationalTime;
}

/** Normalizes standard NTSC fractional rates (23.976, 29.97, 59.94) to exact rational values. */
function normalizeOtioRate(fps: number): number {
  if (Math.abs(fps - 23.976) < 0.01) return 24000 / 1001;
  if (Math.abs(fps - 29.97) < 0.01) return 30000 / 1001;
  if (Math.abs(fps - 59.94) < 0.01) return 60000 / 1001;
  return fps;
}

function rationalFrames(frames: number, rate: number): OtioRationalTime {
  return {
    OTIO_SCHEMA: 'RationalTime.1',
    rate,
    value: frames,
  };
}

function rangeFromFrames(startFrames: number, durationFrames: number, rate: number): OtioTimeRange {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rationalFrames(startFrames, rate),
    duration: rationalFrames(Math.max(1, durationFrames), rate),
  };
}

function targetUrl(absPath: string, relPath: string, relativePaths: boolean): string {
  if (relativePaths) return relPath;
  return pathToFileURL(path.resolve(absPath)).href;
}

interface ComputedClipFrames {
  clip: ResolvedClip;
  inFrames: number;
  availEndFrames: number;
  /** Source range trimmed by head/tail transition handles so OTIO Track duration === edit.durationS. */
  trimmedStartFrames: number;
  trimmedDurationFrames: number;
  transitionIn?: {
    type: string;
    inOffset: number;
    outOffset: number;
  };
}

/**
 * Computes OTIO-spec-valid clip source ranges and transition offsets:
 * in OTIO, a `Transition.1` adds 0 frames to track duration and borrows `out_offset` frames from
 * the outgoing clip's tail handle and `in_offset` frames from the incoming clip's head handle.
 * Trimming those exact handles guarantees both handles stay strictly within `available_range`
 * AND the sum of track clip durations equals `edit.durationS`.
 */
function computeClipFrames(clips: readonly ResolvedClip[], rate: number): ComputedClipFrames[] {
  const entries = clips.map((clip) => {
    const inFrames = Math.max(0, Math.round(clip.inS * rate));
    const rawDurFrames = Math.max(1, Math.round(clip.durationS * rate));
    return {
      clip,
      inFrames,
      availEndFrames: inFrames + rawDurFrames,
      headTrim: 0,
      tailTrim: 0,
      transitionIn: undefined as ComputedClipFrames['transitionIn'],
    };
  });

  for (let i = 1; i < entries.length; i++) {
    const cur = entries[i]!;
    const prev = entries[i - 1]!;
    if (!cur.clip.transitionIn) continue;
    const totalTransFrames = Math.max(1, Math.round(cur.clip.transitionIn.durationS * rate));
    const inOffset = Math.floor(totalTransFrames / 2);
    const outOffset = totalTransFrames - inOffset;
    prev.tailTrim += outOffset;
    cur.headTrim += inOffset;
    cur.transitionIn = {
      type: cur.clip.transitionIn.type,
      inOffset,
      outOffset,
    };
  }

  return entries.map((e) => ({
    clip: e.clip,
    inFrames: e.inFrames,
    availEndFrames: e.availEndFrames,
    trimmedStartFrames: e.inFrames + e.headTrim,
    trimmedDurationFrames: Math.max(1, e.availEndFrames - e.inFrames - e.headTrim - e.tailTrim),
    transitionIn: e.transitionIn,
  }));
}

/**
 * Exports a ResolvedEdit to a valid OpenTimelineIO (`Timeline.1`) JSON document
 * compatible with DaVinci Resolve (Free & Studio), Kdenlive, Premiere Pro, and Final Cut Pro.
 */
export function buildOtioTimeline(edit: ResolvedEdit, options: OtioExportOptions = {}): Record<string, unknown> {
  const relativePaths = options.relativePaths === true;
  const rate = normalizeOtioRate(edit.fps);
  const clipFrames = computeClipFrames(edit.clips, rate);
  const totalTrackFrames = clipFrames.reduce((sum, c) => sum + c.trimmedDurationFrames, 0);

  // V1: Base footage track with handle-valid clips and SMPTE_Dissolve transitions.
  const v1Children: Record<string, unknown>[] = [];
  for (const entry of clipFrames) {
    if (entry.transitionIn) {
      v1Children.push({
        OTIO_SCHEMA: 'Transition.1',
        name: `${entry.transitionIn.type}_${entry.clip.id}`,
        transition_type: 'SMPTE_Dissolve',
        in_offset: rationalFrames(entry.transitionIn.inOffset, rate),
        out_offset: rationalFrames(entry.transitionIn.outOffset, rate),
        metadata: { bayaan: { transitionType: entry.transitionIn.type } },
      });
    }
    v1Children.push({
      OTIO_SCHEMA: 'Clip.1',
      name: entry.clip.id,
      media_reference: {
        OTIO_SCHEMA: 'ExternalReference.1',
        target_url: targetUrl(entry.clip.absSrc, entry.clip.src, relativePaths),
        available_range: rangeFromFrames(0, entry.availEndFrames, rate),
        metadata: {},
      },
      source_range: rangeFromFrames(entry.trimmedStartFrames, entry.trimmedDurationFrames, rate),
      effects: [],
      markers: [],
      metadata: {
        bayaan: {
          fit: entry.clip.fit,
          volume: entry.clip.volume,
          muted: entry.clip.muted,
        },
      },
    });
  }

  const tracks: Record<string, unknown>[] = [
    {
      OTIO_SCHEMA: 'Track.1',
      name: 'V1 Base',
      kind: 'Video',
      children: v1Children,
      effects: [],
      markers: [],
      metadata: {},
    },
  ];

  // V2+: Pack non-overlapping overlays onto minimal video tracks using integer cursorFrames (zero rounding drift).
  const overlayLanes: Array<typeof edit.overlays> = [];
  const sortedOverlays = [...edit.overlays].sort((a, b) => a.atS - b.atS);
  for (const overlay of sortedOverlays) {
    let placed = false;
    for (const lane of overlayLanes) {
      const last = lane[lane.length - 1]!;
      if (last.endS <= overlay.atS + 1e-4) {
        lane.push(overlay);
        placed = true;
        break;
      }
    }
    if (!placed) overlayLanes.push([overlay]);
  }

  overlayLanes.forEach((lane, idx) => {
    const children: Record<string, unknown>[] = [];
    let cursorFrames = 0;
    for (const overlay of lane) {
      const startFrames = Math.max(cursorFrames, Math.round(overlay.atS * rate));
      const durFrames = Math.max(1, Math.round(overlay.durationS * rate));
      const inFrames = overlay.kind === 'image' ? 0 : Math.max(0, Math.round(overlay.inS * rate));
      if (startFrames > cursorFrames) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: '',
          source_range: rangeFromFrames(0, startFrames - cursorFrames, rate),
          effects: [],
          markers: [],
          metadata: {},
        });
      }
      children.push({
        OTIO_SCHEMA: 'Clip.1',
        name: overlay.id,
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          target_url: targetUrl(overlay.absSrc, overlay.src, relativePaths),
          available_range: rangeFromFrames(0, inFrames + durFrames, rate),
          metadata: {},
        },
        source_range: rangeFromFrames(inFrames, durFrames, rate),
        effects: [],
        markers: [],
        metadata: {
          bayaan: {
            kind: overlay.kind,
            x: overlay.x,
            y: overlay.y,
            width: overlay.width ?? null,
            height: overlay.height ?? null,
            fit: overlay.fit ?? null,
            opacity: overlay.opacity,
            ...(overlay.matte
              ? {
                  matte: {
                    src: targetUrl(overlay.matte.absSrc, overlay.matte.src, relativePaths),
                    kind: overlay.matte.kind,
                    inS: overlay.matte.inS,
                    invert: overlay.matte.invert,
                  },
                }
              : {}),
          },
        },
      });
      cursorFrames = startFrames + durFrames;
    }
    tracks.push({
      OTIO_SCHEMA: 'Track.1',
      name: `V${idx + 2} Overlay`,
      kind: 'Video',
      children,
      effects: [],
      markers: [],
      metadata: {},
    });
  });

  // A1: Mastered audio track (matching totalTrackFrames) or handle-trimmed unmuted clip audio with matching transitions.
  if (edit.audio) {
    const audioInFrames = Math.max(0, Math.round(edit.audio.inS * rate));
    tracks.push({
      OTIO_SCHEMA: 'Track.1',
      name: 'A1 Master Mix',
      kind: 'Audio',
      children: [
        {
          OTIO_SCHEMA: 'Clip.1',
          name: 'master_audio',
          media_reference: {
            OTIO_SCHEMA: 'ExternalReference.1',
            target_url: targetUrl(edit.audio.absSrc, edit.audio.src, relativePaths),
            available_range: rangeFromFrames(0, audioInFrames + totalTrackFrames, rate),
            metadata: {},
          },
          source_range: rangeFromFrames(audioInFrames, totalTrackFrames, rate),
          effects: [],
          markers: [],
          metadata: { bayaan: { volume: edit.audio.volume } },
        },
      ],
      effects: [],
      markers: [],
      metadata: {},
    });
  } else {
    const a1Children: Record<string, unknown>[] = [];
    for (let i = 0; i < clipFrames.length; i++) {
      const entry = clipFrames[i]!;
      const prev = i > 0 ? clipFrames[i - 1] : undefined;
      const curAudible = !entry.clip.muted && entry.clip.volume > 0;
      const prevAudible = prev !== undefined && !prev.clip.muted && prev.clip.volume > 0;
      if (entry.transitionIn && curAudible && prevAudible) {
        a1Children.push({
          OTIO_SCHEMA: 'Transition.1',
          name: `audio_${entry.transitionIn.type}_${entry.clip.id}`,
          transition_type: 'SMPTE_Dissolve',
          in_offset: rationalFrames(entry.transitionIn.inOffset, rate),
          out_offset: rationalFrames(entry.transitionIn.outOffset, rate),
          metadata: {},
        });
      }
      if (!curAudible) {
        a1Children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: '',
          source_range: rangeFromFrames(0, entry.trimmedDurationFrames, rate),
          effects: [],
          markers: [],
          metadata: {},
        });
      } else {
        a1Children.push({
          OTIO_SCHEMA: 'Clip.1',
          name: `${entry.clip.id}_audio`,
          media_reference: {
            OTIO_SCHEMA: 'ExternalReference.1',
            target_url: targetUrl(entry.clip.absSrc, entry.clip.src, relativePaths),
            available_range: rangeFromFrames(0, entry.availEndFrames, rate),
            metadata: {},
          },
          source_range: rangeFromFrames(entry.trimmedStartFrames, entry.trimmedDurationFrames, rate),
          effects: [],
          markers: [],
          metadata: { bayaan: { volume: entry.clip.volume } },
        });
      }
    }
    tracks.push({
      OTIO_SCHEMA: 'Track.1',
      name: 'A1 Dialogue/SFX',
      kind: 'Audio',
      children: a1Children,
      effects: [],
      markers: [],
      metadata: {},
    });
  }

  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: edit.name,
    global_start_time: rationalFrames(0, rate),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      children: tracks,
      effects: [],
      markers: [],
      metadata: {},
    },
    metadata: {
      bayaan: {
        schemaVersion: edit.version,
        width: edit.width,
        height: edit.height,
        fps: edit.fps,
      },
    },
  };
}

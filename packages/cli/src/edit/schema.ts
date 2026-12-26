import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { parseAudioTimeline, type AudioTimeline } from '../audio/timeline.js';
import { BayaanError } from '../errors.js';
import { assertNoSymlinkWithin, isWithin } from '../safety.js';

export const DEFAULT_EDIT_CONFIG = '.bayaan/edit.json';

// XML 1.0 forbids C0 control characters other than TAB (0x09), LF (0x0A), CR (0x0D).
// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function isSafeRelativeMediaPath(value: string): boolean {
  if (!value || ILLEGAL_XML_CONTROL.test(value) || value.includes('\\')) return false;
  if (path.isAbsolute(value) || /^[a-z]+:/i.test(value)) return false;
  const parts = value.split('/');
  return parts.every((part) => part.length > 0 && part !== '.' && part !== '..');
}

const xmlSafeLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((v) => !ILLEGAL_XML_CONTROL.test(v), {
    message: 'Labels and IDs in edit.json must not contain control characters.',
  });

const mediaPathSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isSafeRelativeMediaPath, {
    message: 'Media paths in edit.json must be project-relative forward-slash paths without "..", control characters, or URLs.',
  });

export const editTransitionSchema = z.strictObject({
  type: z.enum(['dissolve', 'fadeblack', 'wipeleft', 'wiperight', 'slideleft', 'slideright']).default('dissolve'),
  durationS: z.number().finite().gt(0).max(5),
});

export const editClipSchema = z
  .strictObject({
    id: xmlSafeLabelSchema,
    src: mediaPathSchema,
    /** Source in-point in seconds (defaults to 0). */
    inS: z.number().finite().min(0).default(0),
    /** Source out-point in seconds (mutually exclusive with durationS; alternative to durationS/sceneId). */
    outS: z.number().finite().gt(0).optional(),
    /** Clip duration in seconds (mutually exclusive with outS). */
    durationS: z.number().finite().gt(0).optional(),
    /** Optional scene ID in src/timeline.ts to inherit duration from the single timing source of truth. */
    sceneId: xmlSafeLabelSchema.optional(),
    /** Fit mode when clip aspect ratio differs from canvas: cover (crop-fill) or contain (letterbox). */
    fit: z.enum(['cover', 'contain']).default('cover'),
    /** Playback speed multiplier (0.05..16; e.g. 0.25 stretches a 1s 3D render to 4s). */
    speed: z.number().finite().min(0.05).max(16).default(1),
    /** Loop shorter source media to fill durationS (useful for short ambient/3D loops). */
    loop: z.boolean().default(false),
    /** Linear audio volume multiplier for clip audio when using clip audio (0..4). */
    volume: z.number().finite().min(0).max(4).default(1),
    /** Mute clip native audio (e.g. when using mastered audio.src mix). */
    muted: z.boolean().default(false),
    /** Optional transition INTO this clip from the previous clip on the same track. */
    transitionIn: editTransitionSchema.optional(),
  })
  .refine((clip) => clip.outS === undefined || clip.outS > clip.inS, {
    message: 'Clip outS must be strictly greater than inS.',
  })
  .refine((clip) => !(clip.outS !== undefined && clip.durationS !== undefined), {
    message: 'Clip cannot specify both outS and durationS; pick one.',
  })
  .refine((clip) => clip.outS !== undefined || clip.durationS !== undefined || clip.sceneId !== undefined, {
    message: 'Each clip must define outS, durationS, or sceneId.',
  });

export const editMatteSchema = z
  .strictObject({
    /** Project-relative grayscale luma matte video MP4 or still PNG (white=foreground, black=background). */
    src: mediaPathSchema,
    /** Whether matte is a video MP4 (default) or a still grayscale PNG/WebP mask. */
    kind: z.enum(['video', 'image']).default('video'),
    /** Optional matte source in-point in seconds (defaults to overlay.inS for video mattes, 0 for image mattes). */
    inS: z.number().finite().min(0).optional(),
    /** Invert matte polarity (black=foreground, white=background). */
    invert: z.boolean().default(false),
  })
  .refine((matte) => matte.kind !== 'image' || matte.inS === undefined || matte.inS === 0, {
    message: 'Image mattes (kind: "image") cannot specify a non-zero inS.',
  });

export const editOverlaySchema = z
  .strictObject({
    id: xmlSafeLabelSchema,
    src: mediaPathSchema,
    /** Timeline start in seconds (or inherited from sceneId in src/timeline.ts). */
    atS: z.number().finite().min(0).optional(),
    /** Optional scene ID in src/timeline.ts to anchor overlay start and default duration. */
    sceneId: xmlSafeLabelSchema.optional(),
    /** Optional explicit duration in seconds (defaults to remaining timeline or scene duration). */
    durationS: z.number().finite().gt(0).optional(),
    /** Source in-point in seconds for video overlays (must be 0 for image overlays). */
    inS: z.number().finite().min(0).default(0),
    /** Overlay placement X in output pixels (defaults to 0). */
    x: z.number().finite().int().default(0),
    /** Overlay placement Y in output pixels (defaults to 0). */
    y: z.number().finite().int().default(0),
    /** Optional scaled width in pixels (defaults to intrinsic overlay width). */
    width: z.number().int().positive().max(7680).optional(),
    /** Optional scaled height in pixels. */
    height: z.number().int().positive().max(4320).optional(),
    /** Optional aspect-preserving fit mode (`cover` or `contain`, applied to width×height or canvas size). */
    fit: z.enum(['cover', 'contain']).optional(),
    /** Alpha opacity multiplier in (0, 1]. */
    opacity: z.number().finite().gt(0).max(1).default(1),
    /** Playback speed multiplier for video overlays (0.05..16; must be 1 for image overlays). */
    speed: z.number().finite().min(0.05).max(16).default(1),
    /** Loop shorter video overlay media to fill durationS. */
    loop: z.boolean().default(false),
    /** Whether src is a single still image (PNG/WebP) or an alpha video (ProRes 4444 / VP9). */
    kind: z.enum(['video', 'image']).default('video'),
    /** Optional grayscale luma matte (from `bayaan cutout`) to mask this overlay via `alphamerge`. */
    matte: editMatteSchema.optional(),
  })
  .refine((overlay) => overlay.atS !== undefined || overlay.sceneId !== undefined, {
    message: 'Each overlay must specify either atS or sceneId.',
  })
  .refine((overlay) => overlay.kind !== 'image' || overlay.inS === 0, {
    message: 'Image overlays (kind: "image") cannot specify a non-zero inS.',
  })
  .refine((overlay) => overlay.kind !== 'image' || overlay.speed === 1, {
    message: 'Image overlays (kind: "image") cannot specify speed !== 1.',
  });

export const editAudioSchema = z.strictObject({
  /** Mastered audio track (e.g. public/audio/mix.wav from `bayaan audio build`). */
  src: mediaPathSchema,
  /** Optional audio offset in seconds (defaults to 0). */
  inS: z.number().finite().min(0).default(0),
  /** Linear gain multiplier (defaults to 1). */
  volume: z.number().finite().min(0).max(4).default(1),
});

export const editGraphSchema = z
  .strictObject({
    version: z.literal(1).default(1),
    name: xmlSafeLabelSchema.default('bayaan-edit'),
    fps: z.number().finite().gt(0).max(240).optional(),
    width: z.number().int().min(64).max(7680).default(1920),
    height: z.number().int().min(64).max(4320).default(1080),
    /** Optional path to Remotion timeline.ts for sceneId synchronization (default: src/timeline.ts when referenced). */
    timelineFile: mediaPathSchema.optional(),
    clips: z.array(editClipSchema).min(1),
    overlays: z.array(editOverlaySchema).default([]),
    audio: editAudioSchema.optional(),
  })
  .refine((graph) => graph.width % 2 === 0 && graph.height % 2 === 0, {
    message: 'Edit canvas width and height must be even integers for YUV 4:2:0 encoding.',
  })
  .refine((graph) => new Set(graph.clips.map((c) => c.id)).size === graph.clips.length, {
    message: 'Clip IDs in edit.json must be unique.',
  })
  .refine((graph) => new Set(graph.overlays.map((o) => o.id)).size === graph.overlays.length, {
    message: 'Overlay IDs in edit.json must be unique.',
  });

export type EditGraphInput = z.input<typeof editGraphSchema>;
export type EditGraph = z.infer<typeof editGraphSchema>;
export type EditClip = z.infer<typeof editClipSchema>;
export type EditOverlay = z.infer<typeof editOverlaySchema>;
export type EditMatte = z.infer<typeof editMatteSchema>;
export type EditTransition = z.infer<typeof editTransitionSchema>;

export interface ResolvedClip {
  id: string;
  src: string;
  absSrc: string;
  inS: number;
  outS: number;
  durationS: number;
  timelineStartS: number;
  timelineEndS: number;
  fit: 'cover' | 'contain';
  speed: number;
  loop: boolean;
  volume: number;
  muted: boolean;
  transitionIn?: EditTransition;
}

export interface ResolvedMatte {
  src: string;
  absSrc: string;
  kind: 'video' | 'image';
  inS: number;
  invert: boolean;
}

export interface ResolvedOverlay {
  id: string;
  src: string;
  absSrc: string;
  kind: 'video' | 'image';
  inS: number;
  atS: number;
  endS: number;
  durationS: number;
  x: number;
  y: number;
  width?: number;
  height?: number;
  fit?: 'cover' | 'contain';
  opacity: number;
  speed: number;
  loop: boolean;
  matte?: ResolvedMatte;
}

export interface ResolvedEdit {
  version: 1;
  name: string;
  fps: number;
  width: number;
  height: number;
  durationS: number;
  clips: ResolvedClip[];
  overlays: ResolvedOverlay[];
  audio?: {
    src: string;
    absSrc: string;
    inS: number;
    volume: number;
  };
}

function roundTime(seconds: number): number {
  return Math.round(seconds * 10000) / 10000;
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join('.') : 'root';
      return `${where}: ${issue.message}`;
    })
    .join('; ');
}

/** Resolves an EditGraph against project paths and (optionally) `src/timeline.ts` scene timings. */
export async function resolveEditGraph(
  rawGraph: unknown,
  projectDir: string,
  options: { timeline?: AudioTimeline } = {},
): Promise<ResolvedEdit> {
  const parsedResult = editGraphSchema.safeParse(rawGraph);
  if (!parsedResult.success) {
    throw new BayaanError(`Invalid edit graph: ${formatZodIssues(parsedResult.error)}`);
  }
  const graph = parsedResult.data;

  const needsTimeline =
    graph.timelineFile !== undefined ||
    graph.clips.some((c) => c.sceneId !== undefined) ||
    graph.overlays.some((o) => o.sceneId !== undefined);

  let timeline: AudioTimeline | undefined = options.timeline;
  if (!timeline && needsTimeline) {
    const timelineRel = graph.timelineFile ?? 'src/timeline.ts';
    const timelineAbs = path.resolve(projectDir, timelineRel);
    if (!isWithin(projectDir, timelineAbs)) {
      throw new BayaanError(`timelineFile must stay inside project directory: ${timelineRel}`);
    }
    await assertNoSymlinkWithin(projectDir, timelineAbs, 'read');
    let source: string;
    try {
      source = await readFile(timelineAbs, 'utf8');
    } catch (error) {
      throw new BayaanError(
        `Edit references sceneId/timelineFile (${timelineRel}), but file could not be read: ${(error as Error).message}`,
      );
    }
    timeline = parseAudioTimeline(source);
  }

  const fps = graph.fps ?? timeline?.fps ?? 30;
  const resolvedClips: ResolvedClip[] = [];
  let cursorS = 0;

  for (let i = 0; i < graph.clips.length; i++) {
    const clip = graph.clips[i]!;
    const absSrc = path.resolve(projectDir, clip.src);
    if (!isWithin(projectDir, absSrc)) {
      throw new BayaanError(`Clip "${clip.id}" path escapes project directory: ${clip.src}`);
    }
    await assertNoSymlinkWithin(projectDir, absSrc, 'read');

    let durationS: number;
    if (clip.outS !== undefined) {
      durationS = (clip.outS - clip.inS) / clip.speed;
    } else if (clip.durationS !== undefined) {
      durationS = clip.durationS;
    } else if (clip.sceneId !== undefined) {
      const range = timeline?.ranges.get(clip.sceneId);
      if (!range) {
        throw new BayaanError(`Clip "${clip.id}" references unknown sceneId "${clip.sceneId}" in timeline.ts.`);
      }
      durationS = range.durationInFrames / (timeline?.fps ?? fps);
    } else {
      throw new BayaanError(`Clip "${clip.id}" has no duration.`);
    }

    if (durationS <= 0) {
      throw new BayaanError(`Clip "${clip.id}" resolved to non-positive duration (${durationS}s).`);
    }

    const transitionIn = clip.transitionIn;
    if (transitionIn) {
      if (i === 0) {
        throw new BayaanError(`Clip "${clip.id}" cannot define transitionIn on the first clip of a track.`);
      }
      const prev = resolvedClips[i - 1]!;
      const prevUsed = prev.transitionIn?.durationS ?? 0;
      const maxOverlap = Math.min(prev.durationS - prevUsed, durationS) - 0.05;
      if (transitionIn.durationS > maxOverlap) {
        throw new BayaanError(
          `Clip "${clip.id}" transitionIn (${transitionIn.durationS}s) exceeds safe non-overlapping duration of adjacent clips ` +
            `(available on "${prev.id}": ${roundTime(Math.max(0, prev.durationS - prevUsed))}s, "${clip.id}": ${roundTime(durationS)}s).`,
        );
      }
      cursorS = Math.max(0, cursorS - transitionIn.durationS);
    }

    const startS = roundTime(cursorS);
    const endS = roundTime(startS + durationS);
    const sourceSpanS = clip.outS !== undefined ? clip.outS - clip.inS : durationS * clip.speed;
    resolvedClips.push({
      id: clip.id,
      src: clip.src,
      absSrc,
      inS: roundTime(clip.inS),
      outS: roundTime(clip.inS + sourceSpanS),
      durationS: roundTime(durationS),
      timelineStartS: startS,
      timelineEndS: endS,
      fit: clip.fit,
      speed: clip.speed,
      loop: clip.loop,
      volume: clip.volume,
      muted: clip.muted,
      ...(transitionIn ? { transitionIn } : {}),
    });
    cursorS = endS;
  }

  const totalDurationS = roundTime(cursorS);
  const resolvedOverlays: ResolvedOverlay[] = [];

  for (const overlay of graph.overlays) {
    const absSrc = path.resolve(projectDir, overlay.src);
    if (!isWithin(projectDir, absSrc)) {
      throw new BayaanError(`Overlay "${overlay.id}" path escapes project directory: ${overlay.src}`);
    }
    await assertNoSymlinkWithin(projectDir, absSrc, 'read');

    let atS: number;
    let defaultDurationS: number | undefined;
    if (overlay.sceneId !== undefined) {
      const range = timeline?.ranges.get(overlay.sceneId);
      if (!range) {
        throw new BayaanError(`Overlay "${overlay.id}" references unknown sceneId "${overlay.sceneId}" in timeline.ts.`);
      }
      const tlFps = timeline?.fps ?? fps;
      atS = overlay.atS ?? range.from / tlFps;
      defaultDurationS = range.durationInFrames / tlFps;
    } else {
      atS = overlay.atS ?? 0;
    }

    if (atS >= totalDurationS) {
      throw new BayaanError(
        `Overlay "${overlay.id}" starts at ${atS}s which is at or beyond total edit duration (${totalDurationS}s).`,
      );
    }
    const rawDuration = overlay.durationS ?? defaultDurationS ?? (totalDurationS - atS);
    const durationS = roundTime(Math.min(rawDuration, totalDurationS - atS));
    if (durationS <= 0) {
      throw new BayaanError(`Overlay "${overlay.id}" resolved to non-positive duration.`);
    }

    let resolvedMatte: ResolvedMatte | undefined;
    if (overlay.matte) {
      const matteAbsSrc = path.resolve(projectDir, overlay.matte.src);
      if (!isWithin(projectDir, matteAbsSrc)) {
        throw new BayaanError(`Overlay "${overlay.id}" matte path escapes project directory: ${overlay.matte.src}`);
      }
      await assertNoSymlinkWithin(projectDir, matteAbsSrc, 'read');
      const overlayInS = overlay.kind === 'image' ? 0 : roundTime(overlay.inS);
      resolvedMatte = {
        src: overlay.matte.src,
        absSrc: matteAbsSrc,
        kind: overlay.matte.kind,
        inS: overlay.matte.kind === 'image' ? 0 : roundTime(overlay.matte.inS ?? overlayInS),
        invert: overlay.matte.invert,
      };
    }

    resolvedOverlays.push({
      id: overlay.id,
      src: overlay.src,
      absSrc,
      kind: overlay.kind,
      inS: overlay.kind === 'image' ? 0 : roundTime(overlay.inS),
      atS: roundTime(atS),
      endS: roundTime(atS + durationS),
      durationS,
      x: overlay.x,
      y: overlay.y,
      ...(overlay.width !== undefined ? { width: overlay.width } : {}),
      ...(overlay.height !== undefined ? { height: overlay.height } : {}),
      ...(overlay.fit !== undefined ? { fit: overlay.fit } : {}),
      opacity: overlay.opacity,
      speed: overlay.kind === 'image' ? 1 : overlay.speed,
      loop: overlay.kind === 'image' ? false : overlay.loop,
      ...(resolvedMatte ? { matte: resolvedMatte } : {}),
    });
  }

  let resolvedAudio: ResolvedEdit['audio'];
  if (graph.audio) {
    const absSrc = path.resolve(projectDir, graph.audio.src);
    if (!isWithin(projectDir, absSrc)) {
      throw new BayaanError(`Audio path escapes project directory: ${graph.audio.src}`);
    }
    await assertNoSymlinkWithin(projectDir, absSrc, 'read');
    resolvedAudio = {
      src: graph.audio.src,
      absSrc,
      inS: roundTime(graph.audio.inS),
      volume: graph.audio.volume,
    };
  }

  return {
    version: 1,
    name: graph.name,
    fps,
    width: graph.width,
    height: graph.height,
    durationS: totalDurationS,
    clips: resolvedClips,
    overlays: resolvedOverlays,
    ...(resolvedAudio ? { audio: resolvedAudio } : {}),
  };
}

/** Loads and validates `.bayaan/edit.json` (or custom path) from `projectDir`. */
export async function loadEditGraph(projectDir: string, editFile = DEFAULT_EDIT_CONFIG): Promise<ResolvedEdit> {
  const fullPath = path.resolve(projectDir, editFile);
  if (!isWithin(projectDir, fullPath)) {
    throw new BayaanError(`--edit path must stay inside project directory: ${editFile}`);
  }
  await assertNoSymlinkWithin(projectDir, fullPath, 'read');
  let text: string;
  try {
    text = await readFile(fullPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new BayaanError(
        `Edit graph not found at ${editFile}. Create ${DEFAULT_EDIT_CONFIG} with { "clips": [{ "id": "c1", "src": "media/clip.mp4", "durationS": 5 }] } or pass --edit <file>.`,
      );
    }
    throw new BayaanError(`Could not read edit graph ${editFile}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new BayaanError(`Invalid JSON in ${editFile}: ${(error as Error).message}`);
  }
  return resolveEditGraph(parsed, projectDir);
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PaletteFile } from '../analysis/palette.js';
import { BayaanError } from '../errors.js';
import { parseFrameFileName } from '../media/time.js';
import type { Timeline, TimelineScene } from './timeline.js';

/** Root of the Remotion project templates shipped with the package (`packages/cli/templates/remotion`). */
export const TEMPLATES_DIR = fileURLToPath(new URL('../../templates/remotion/', import.meta.url));

/** Static project files: template path (relative to {@link TEMPLATES_DIR}) → generated path. */
export const PROJECT_TEMPLATES: readonly (readonly [template: string, target: string])[] = [
  ['package.json.tmpl', 'package.json'],
  ['remotion.config.ts.tmpl', 'remotion.config.ts'],
  ['tsconfig.json.tmpl', 'tsconfig.json'],
  // npm drops `.gitignore` from published packages, so the template has no leading dot.
  ['gitignore.tmpl', '.gitignore'],
  ['README.md.tmpl', 'README.md'],
  ['src/index.ts.tmpl', 'src/index.ts'],
  ['src/Root.tsx.tmpl', 'src/Root.tsx'],
  ['src/Main.tsx.tmpl', 'src/Main.tsx'],
  ['src/timeline.ts.tmpl', 'src/timeline.ts'],
  ['src/theme.ts.tmpl', 'src/theme.ts'],
  ['src/scenes/types.ts.tmpl', 'src/scenes/types.ts'],
];

/** Rendered once per timeline scene as `src/scenes/SceneNN.tsx`. */
export const SCENE_TEMPLATE = 'src/scenes/Scene.tsx.tmpl';

const TOKEN = /__([A-Z][A-Z0-9_]*)__/g;

/**
 * Replaces `__KEY__` tokens (upper snake case) with `vars.KEY`. Throws when a token has no value, so
 * a template and its generator can never silently drift apart.
 */
export function renderTemplate(template: string, vars: Readonly<Record<string, string | number>>, name = 'template'): string {
  return template.replace(TOKEN, (_match, key: string) => {
    const value = vars[key];
    if (value === undefined) throw new BayaanError(`Template ${name} uses __${key}__ but no value was provided.`);
    return String(value);
  });
}

/** A reference frame on disk, identified by its timestamp (see `frameFileName`). */
export interface ReferenceFrame {
  time: number;
  name: string;
}

export interface ScaffoldModel {
  packageName: string;
  compositionId: string;
  referenceName: string;
  referenceDuration: number;
  width: number;
  height: number;
  timeline: Timeline;
  palette: PaletteFile | null;
  /** Project-relative POSIX directory holding the reference frames, or null when none were extracted. */
  framesDir: string | null;
  frames: readonly ReferenceFrame[];
  /** Audio path relative to `public/` (for `staticFile`), or null when the reference has no audio. */
  audio: string | null;
}

/** `scene01` → `Scene01`. */
export function sceneComponentName(scene: Pick<TimelineScene, 'index'>): string {
  return `Scene${String(scene.index + 1).padStart(2, '0')}`;
}

/** Remotion composition id (letters, digits, hyphens) in PascalCase: `synthetic-spot` → `SyntheticSpot`. */
export function compositionIdFor(name: string): string {
  const id = name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join('');
  if (!id) return 'Reference';
  return /^[0-9]/.test(id) ? `Ref${id}` : id;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Picks background (heaviest colour), the most legible foreground and an accent from a palette. */
export function themeColors(colors: readonly string[]): { background: string; foreground: string; accent: string } {
  const background = colors[0] ?? '#000000';
  const candidates = [...colors.slice(1), '#ffffff', '#000000'];
  const legible = colors.slice(1).find((color) => contrastRatio(color, background) >= 4.5);
  const foreground =
    legible ?? candidates.reduce((best, color) => (contrastRatio(color, background) > contrastRatio(best, background) ? color : best));
  const accent = colors.slice(1).find((color) => color !== foreground) ?? foreground;
  return { background, foreground, accent };
}

function framesHint(model: ScaffoldModel, scene: TimelineScene): string {
  if (!model.framesDir) return `none extracted; run \`bayaan analyze\` to sample frames`;
  const [start, end] = scene.refRange;
  const isLast = scene.index === model.timeline.scenes.length - 1;
  const inRange = model.frames.filter((frame) => frame.time >= start && (frame.time < end || (isLast && frame.time <= end)));
  const first = inRange[0];
  const last = inRange.at(-1);
  if (!first || !last) return `${model.framesDir}/ (no frame sampled in this range; zoom in instead)`;
  if (first === last) return `${model.framesDir}/${first.name}`;
  return `${model.framesDir}/${first.name} … ${last.name} (${inRange.length} frames)`;
}

function scenePalette(model: ScaffoldModel, scene: TimelineScene): string[] {
  const own = model.palette?.scenes.find((entry) => entry.index === scene.refIndex)?.colors;
  return (own && own.length > 0 ? own : (model.palette?.overall ?? [])).map((color) => color.hex);
}

const literal = (value: unknown) => JSON.stringify(value);
const list = (values: readonly unknown[]) => values.map(literal).join(', ');

/** Renders every generated file as `project-relative POSIX path → content`. */
export async function renderProject(model: ScaffoldModel, templatesDir = TEMPLATES_DIR): Promise<Map<string, string>> {
  const { timeline } = model;
  const overall = (model.palette?.overall ?? []).map((color) => color.hex);
  const colors = themeColors(overall);

  const vars: Record<string, string | number> = {
    PACKAGE_NAME: model.packageName,
    COMPOSITION_ID: model.compositionId,
    REFERENCE_NAME: model.referenceName,
    REFERENCE_DURATION: model.referenceDuration,
    REFERENCE_FRAMES: literal(model.framesDir),
    REFERENCE_AUDIO: literal(model.audio),
    FPS: timeline.fps,
    WIDTH: model.width,
    HEIGHT: model.height,
    DURATION_IN_FRAMES: timeline.durationInFrames,
    SCENES: timeline.scenes
      .map(
        (scene) =>
          `  {id: ${literal(scene.id)}, from: ${scene.from}, durationInFrames: ${scene.durationInFrames}, ` +
          `refRange: [${scene.refRange[0]}, ${scene.refRange[1]}]},`,
      )
      .join('\n'),
    BEATS: timeline.beats.join(', '),
    SCENE_IMPORTS: timeline.scenes
      .map((scene) => `import {${sceneComponentName(scene)}} from "./scenes/${sceneComponentName(scene)}";`)
      .join('\n'),
    SCENE_COMPONENTS: timeline.scenes.map((scene) => `  ${scene.id}: ${sceneComponentName(scene)},`).join('\n'),
    PALETTE: list(overall),
    SCENE_PALETTES: timeline.scenes.map((scene) => `  ${scene.id}: [${list(scenePalette(model, scene))}],`).join('\n'),
    BACKGROUND: colors.background,
    FOREGROUND: colors.foreground,
    ACCENT: colors.accent,
  };

  const read = (template: string) => readFile(path.join(templatesDir, template), 'utf8');
  const files = new Map<string, string>();
  for (const [template, target] of PROJECT_TEMPLATES) {
    files.set(target, renderTemplate(await read(template), vars, template));
  }

  const sceneTemplate = await read(SCENE_TEMPLATE);
  for (const scene of timeline.scenes) {
    const component = sceneComponentName(scene);
    files.set(
      `src/scenes/${component}.tsx`,
      renderTemplate(
        sceneTemplate,
        {
          ...vars,
          SCENE_ID: scene.id,
          COMPONENT: component,
          REF_FROM: scene.refRange[0],
          REF_TO: scene.refRange[1],
          FRAME_FROM: scene.from,
          FRAME_LAST: scene.from + scene.durationInFrames - 1,
          FRAMES_HINT: framesHint(model, scene),
          FONT_SIZE: Math.max(12, Math.round(model.height / 12)),
        },
        SCENE_TEMPLATE,
      ),
    );
  }
  return files;
}

/** Frames listed by name, as written by `analyze` (timestamp-named `t000001.250.jpg`); others are ignored. */
export function referenceFrames(names: readonly string[]): ReferenceFrame[] {
  return names
    .map((name) => ({ name, time: parseFrameFileName(name) }))
    .filter((frame): frame is ReferenceFrame => frame.time !== undefined)
    .sort((a, b) => a.time - b.time);
}

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export type MediaTag = 'Video' | 'OffthreadVideo' | 'Audio';

export interface MediaUsage {
  file: string;
  line: number;
  tag: MediaTag;
  asset: string;
  startFromFrames: number;
  playbackRate: number;
  loop: boolean;
  muted: boolean;
  volume: number;
  sequenceFromFrames: number | null;
  sequenceDurationFrames: number | null;
  sequenceId: string;
}

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.bayaan', 'out', 'build']);

/** Evaluates simple numeric literals and `a * b` / `a + b` / `a - b` expressions (no eval). */
export function evalSimpleNumericExpr(expr: string): number | null {
  const trimmed = expr.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const simple = /^(\d+(?:\.\d+)?)\s*([*+\-/])\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (!simple) return null;
  const a = Number(simple[1]);
  const op = simple[2];
  const b = Number(simple[3]);
  if (op === '*') return a * b;
  if (op === '+') return a + b;
  if (op === '-') return a - b;
  if (op === '/' && b !== 0) return a / b;
  return null;
}

function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function readNumericProp(attrs: string, name: string): number | null {
  const braceMatch = new RegExp(`\\b${name}=\\{([^}]+)\\}`).exec(attrs);
  if (braceMatch?.[1] !== undefined) return evalSimpleNumericExpr(braceMatch[1]);
  const strMatch = new RegExp(`\\b${name}=["'](-?\\d+(?:\\.\\d+)?)["']`).exec(attrs);
  if (strMatch?.[1] !== undefined) return Number(strMatch[1]);
  return null;
}

function hasBooleanProp(attrs: string, name: string): boolean {
  if (new RegExp(`\\b${name}=\\{\\s*true\\s*\\}`).test(attrs)) return true;
  if (new RegExp(`\\b${name}=\\{\\s*false\\s*\\}`).test(attrs)) return false;
  return new RegExp(`(?:^|\\s)${name}(?=\\s|$|/)`).test(attrs);
}

/** Reads `export const FPS = <number>;` from `src/timeline.ts` when present. */
export function detectProjectFps(projectDir: string): number {
  for (const rel of ['src/timeline.ts', 'src/constants.ts']) {
    const file = path.join(projectDir, rel);
    try {
      const content = readFileSync(file, 'utf8');
      const match = /export\s+const\s+FPS\s*=\s*(\d+(?:\.\d+)?)/.exec(content);
      if (match?.[1]) return Number(match[1]);
    } catch {
      // try next
    }
  }
  return 30;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (/\.(tsx|ts|jsx|js)$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

interface SequenceFrame {
  from: number | null;
  duration: number | null;
  id: string;
}

/**
 * Scans a TSX/TS source string for `<Sequence>` bounds and `<Video>` / `<OffthreadVideo>` / `<Audio>`
 * elements referencing literal `staticFile("...")` paths.
 */
export function scanTsxMediaUsages(source: string, relativeFile: string): MediaUsage[] {
  const usages: MediaUsage[] = [];
  const seqStack: SequenceFrame[] = [];
  let seqCounter = 0;

  const tagRegex = /<(\/?)(Sequence|OffthreadVideo|Video|Audio)\b([^>]*)(\/?)>/g;
  for (const match of source.matchAll(tagRegex)) {
    const closing = match[1] === '/';
    const tag = match[2] as 'Sequence' | MediaTag;
    const attrs = match[3] ?? '';
    const selfClosing = match[4] === '/';
    const offset = match.index ?? 0;

    if (tag === 'Sequence') {
      if (closing) {
        seqStack.pop();
      } else if (!selfClosing) {
        seqCounter += 1;
        seqStack.push({
          from: readNumericProp(attrs, 'from'),
          duration: readNumericProp(attrs, 'durationInFrames'),
          id: `${relativeFile}#seq${seqCounter}`,
        });
      }
      continue;
    }

    if (closing) continue;
    const staticMatch = /staticFile\(\s*["'`]([^"'`]+)["'`]\s*\)/.exec(attrs);
    if (!staticMatch?.[1]) continue;

    const activeSeq = seqStack.at(-1);
    const startFromFrames = Math.max(0, readNumericProp(attrs, 'startFrom') ?? 0);
    const playbackRate = Math.max(0.01, readNumericProp(attrs, 'playbackRate') ?? 1);
    const volumeProp = readNumericProp(attrs, 'volume');
    const muted = hasBooleanProp(attrs, 'muted') || volumeProp === 0;
    const loop = hasBooleanProp(attrs, 'loop');
    const line = lineOf(source, offset);

    usages.push({
      file: relativeFile,
      line,
      tag,
      asset: staticMatch[1].replace(/^\/+/, ''),
      startFromFrames,
      playbackRate,
      loop,
      muted,
      volume: muted ? 0 : (volumeProp ?? 1),
      sequenceFromFrames: activeSeq?.from ?? null,
      sequenceDurationFrames: activeSeq?.duration ?? null,
      sequenceId: activeSeq?.id ?? `${relativeFile}#L${line}`,
    });
  }

  return usages;
}

type AudioImport = Pick<MediaUsage, 'file' | 'line' | 'asset'>;

// Preserve source locations, quoted paths and URLs while ignoring disabled scaffold code.
function withoutComments(source: string): string {
  return source.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (text) => text.startsWith('/') ? text.replace(/[^\n]/g, ' ') : text);
}

/** Resolve only the scaffold's literal timeline settings, never execute project code. */
function timelineAudio(projectDir: string): Map<string, string> {
  const values = new Map<string, string>();
  try {
    const timeline = withoutComments(readFileSync(path.join(projectDir, 'src/timeline.ts'), 'utf8'));
    const ref = /^\s*export\s+const\s+reference\s*=\s*\{([^{}]*)\}/m.exec(timeline)?.[1];
    const audio = /(?:^|,|\n)\s*audio\s*:\s*["'`]([^"'`]+)["'`]/.exec(ref ?? '')?.[1];
    const music = /^\s*export\s+const\s+music(?:\s*:[^=]+)?\s*=\s*["'`]([^"'`]+)["'`]/m.exec(timeline)?.[1];
    if (audio) values.set('reference.audio', audio);
    if (music) values.set('music', music);
  } catch {
    // No scaffold timeline.
  }
  return values;
}

/** Include staticFile calls outside JSX (e.g. a shared track constant) and public asset imports. */
function scanAudioImports(source: string, file: string, timeline: Map<string, string>): AudioImport[] {
  const imports: AudioImport[] = [];
  const pattern = /\bstaticFile\s*\(\s*(?:["'`]([^"'`]+)["'`]|(reference\.audio|music))\s*\)|\b(?:from|import)\s*["'](?:\.\.?\/|\/)*public\/([^"']+)["']|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (const match of source.matchAll(pattern)) {
    const value = match[1] ?? timeline.get(match[2] ?? '') ?? match[3];
    if (!value || value.includes('${') || !/\.(?:mp3|m4a|wav|aac|ogg|opus|flac|aiff?|weba)$/i.test(value)) continue;
    imports.push({ file, line: lineOf(source, match.index), asset: value.replace(/^\/+/, '') });
  }
  return imports;
}

/** Scans all source files under `<projectDir>/src/` for Remotion media usages. */
export function scanProjectMedia(projectDir: string): { fps: number; usages: MediaUsage[]; audioImports: AudioImport[] } {
  const fps = detectProjectFps(projectDir);
  const srcDir = path.join(projectDir, 'src');
  const files = collectSourceFiles(statSync(srcDir, { throwIfNoEntry: false })?.isDirectory() ? srcDir : projectDir);
  const usages: MediaUsage[] = [];
  const audioImports: AudioImport[] = [];
  const timeline = timelineAudio(projectDir);
  for (const file of files) {
    const rel = path.relative(projectDir, file).split(path.sep).join('/');
    const source = withoutComments(readFileSync(file, 'utf8'));
    usages.push(...scanTsxMediaUsages(source, rel));
    audioImports.push(...scanAudioImports(source, rel, timeline));
  }
  return { fps, usages, audioImports };
}

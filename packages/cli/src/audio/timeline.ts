import { BayaanError } from '../errors.js';

export interface AudioTimeline {
  fps: number;
  durationInFrames: number;
  ranges: Map<string, { from: number; durationInFrames: number }>;
}

/** Offsets are into the original source, excluding surrounding trivia. */
export interface TimelineNumber {
  value: number;
  start: number;
  end: number;
  comma?: number;
}

interface TimelineRange {
  kind: 'scene' | 'act';
  from: TimelineNumber;
  durationInFrames: TimelineNumber;
}

// Only the scaffold's literal subset is data. Never load the project's modules,
// including for type information. Keep strings/comments opaque when finding exports.
function tokenize(source: string) {
  if (source.length > 2_000_000) throw new BayaanError('timeline.ts is too large');
  const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`|[\w$]+(?:\.\d+)?|[^\s"'`]/y;
  const tokens: string[] = [];
  const starts: number[] = [];
  let lineBreak = false;
  while (token.lastIndex < source.length) {
    const start = token.lastIndex;
    const text = token.exec(source)?.[0];
    if (!text || (text === '/' && source[start + 1] === '*')) {
      throw new BayaanError(`Invalid string or comment in timeline.ts at character ${start}`);
    }
    if (/^\s|^\/[/*]/.test(text)) {
      lineBreak ||= /[\r\n]/.test(text);
      continue;
    }
    // Also accept semicolon-free declarations on separate lines.
    if (lineBreak && text === 'export' && tokens.length && tokens.at(-1) !== ';') {
      tokens.push(';');
      starts.push(start);
    }
    lineBreak = false;
    if (tokens.length >= 250_000) throw new BayaanError('Too many tokens in timeline.ts');
    tokens.push(text);
    starts.push(start);
  }
  return { tokens, starts };
}

const identifier = /^[a-zA-Z_$][\w$]*$/;
const decimal = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

function readExports(source: string, editable: boolean): Map<string, unknown> {
  const { tokens, starts } = tokenize(source);
  const names = new Set(['FPS', 'DURATION_IN_FRAMES', 'scenes', 'acts']);
  if (editable) names.add('beats');
  const values = new Map<string, unknown>();
  let i = 0;
  let name = '';

  function invalid(message: string): never {
    throw new BayaanError(`Invalid timeline.ts ${name}: ${message} near ${tokens[i]?.slice(0, 50) ?? 'EOF'}`);
  }
  function take(text: string): boolean {
    if (tokens[i] !== text) return false;
    i++;
    return true;
  }
  function expect(text: string) {
    if (!take(text)) invalid(`expected "${text}"`);
  }
  function stringLiteral(): string {
    const text = tokens[i];
    if (text?.startsWith('"')) {
      try {
        const value = JSON.parse(text);
        i++;
        return value;
      } catch {
        invalid('invalid string literal');
      }
    }
    if (text?.startsWith("'") && !text.includes('\\')) {
      i++;
      return text.slice(1, -1);
    }
    invalid('expected a quoted string');
  }

  // Parse nested metadata too (refRange, marks, ...), so spreads, calls and
  // computed properties cannot change the meaning of an otherwise literal range.
  function literal(depth = 0): unknown {
    if (depth > 16) invalid('literal nested too deeply');
    if (take('[')) {
      const array: unknown[] = [];
      while (tokens[i] !== ']') {
        array.push(literal(depth + 1));
        if (!take(',')) break;
      }
      expect(']');
      return array;
    }
    if (take('{')) {
      const fields = new Map<string, unknown>();
      while (tokens[i] !== '}') {
        const key = identifier.test(tokens[i] ?? '') ? tokens[i++]! : stringLiteral();
        if (fields.has(key)) invalid(`duplicate key ${key}`);
        expect(':');
        fields.set(key, literal(depth + 1));
        if (!take(',')) break;
      }
      expect('}');
      return fields;
    }
    if (take('true')) return true;
    if (take('false')) return false;
    if (take('null')) return null;
    if (/^["']/.test(tokens[i] ?? '')) return stringLiteral();
    const start = starts[i]!;
    const sign = take('-') ? -1 : 1;
    if (!decimal.test(tokens[i] ?? '')) invalid('expected a literal');
    const end = starts[i]! + tokens[i]!.length;
    const value = sign * Number(tokens[i++]);
    return { value, start, end, comma: tokens[i] === ',' ? starts[i] : undefined } satisfies TimelineNumber;
  }

  function typeAnnotation(array: boolean) {
    if (!array) return expect('number');
    take('readonly');
    if (!identifier.test(tokens[i] ?? '')) invalid('expected an array type');
    i++;
    expect('[');
    expect(']');
  }

  // A writer must not silently leave optional timing exports stale.
  function checkIndirectExport() {
    if (tokens[i] === '*') invalid('unsupported wildcard export');
    if (tokens[i] === '{') {
      for (let j = i + 1; j < tokens.length && tokens[j] !== '}'; j++) {
        const exported = tokens[j]!.replace(/^["']|["']$/g, '');
        if (names.has(exported) && tokens[j + 1] !== 'as') invalid(`unsupported export of ${exported}`);
      }
    }
    let j = i;
    if (tokens[j] === 'declare' || tokens[j] === 'async') j++;
    if (['let', 'var', 'const', 'function', 'class', 'enum'].includes(tokens[j]!)) {
      j++;
      if (tokens[j] === '*') j++;
      if (tokens[j] === '{' || tokens[j] === '[') invalid('unsupported destructured export');
      if (names.has(tokens[j]!)) invalid(`expected a literal export const ${tokens[j]}`);
    }
  }

  const closing = new Map([['{', '}'], ['[', ']'], ['(', ')']]);
  const stack: string[] = [];
  let variableExport = false;
  while (i < tokens.length) {
    const text = tokens[i++]!;
    if (closing.has(text)) stack.push(closing.get(text)!);
    if (['}', ']', ')'].includes(text) && stack.pop() !== text) invalid('unbalanced brackets');
    if (stack.length) continue;
    if (text === ';') variableExport = false;
    if (editable && variableExport && text === ',' && names.has(tokens[i]!)) {
      invalid(`expected a separate export const ${tokens[i]}`);
    }
    if (text !== 'export') continue;
    name = '';
    const boundary = i === 1 || tokens[i - 2] === ';';
    if (!editable && !boundary) continue;
    variableExport = ['const', 'let', 'var'].includes(tokens[i]!);
    if (editable && tokens[i] !== 'const') checkIndirectExport();
    if (!take('const')) continue;
    if (editable && (tokens[i] === '{' || tokens[i] === '[')) invalid('unsupported destructured export');
    name = tokens[i++] ?? '';
    if (!names.has(name)) continue;
    if (!boundary) invalid('expected a declaration boundary');
    if (values.has(name)) invalid('duplicate export');
    const array = name === 'scenes' || name === 'acts' || name === 'beats';
    if (take(':')) typeAnnotation(array);
    expect('=');
    values.set(name, literal());
    if (take('as')) expect('const');
    if (take('satisfies')) typeAnnotation(array);
    if (i < tokens.length) expect(';');
    variableExport = false;
  }
  if (stack.length) invalid('unclosed brackets');
  return values;
}

function isNumber(value: unknown): value is TimelineNumber {
  return typeof value === 'object' && value !== null && 'value' in value;
}

/** Parse the editable timing subset; audio-only readers do not depend on the beats export. */
export function parseTimelineSource(source: string, editable = true) {
  const values = readExports(source, editable);
  function isFrame(value: unknown): value is TimelineNumber {
    // A nonzero fractional part near MAX_SAFE_INTEGER can round to an integer.
    return isNumber(value) && Number.isSafeInteger(value.value) &&
      (!editable || !/\.\d*[1-9]/.test(source.slice(value.start, value.end)));
  }
  const fps = values.get('FPS');
  const durationInFrames = values.get('DURATION_IN_FRAMES');
  if (!isNumber(fps) || !Number.isFinite(fps.value) || fps.value <= 0 || (editable && fps.value > Number.MAX_SAFE_INTEGER)) {
    throw new BayaanError('timeline.ts must export a positive literal FPS');
  }
  if (!isFrame(durationInFrames) || durationInFrames.value <= 0) {
    throw new BayaanError('timeline.ts must export a positive integer DURATION_IN_FRAMES');
  }

  const ranges = new Map<string, TimelineRange>();
  for (const name of ['scenes', 'acts']) {
    if (name === 'acts' && !values.has(name)) continue;
    const entries = values.get(name);
    if (!Array.isArray(entries)) throw new BayaanError(`timeline.ts must export a literal ${name} array`);
    for (const [index, entry] of entries.entries()) {
      if (!(entry instanceof Map) || typeof entry.get('id') !== 'string' || !/^\S+$/.test(entry.get('id'))) {
        throw new BayaanError(`Invalid timeline.ts ${name}[${index}]: expected an id without whitespace`);
      }
      const id = entry.get('id');
      const from = entry.get('from');
      const length = entry.get('durationInFrames');
      if (ranges.has(id)) throw new BayaanError(`Duplicate timeline id "${id}"`);
      if (!isFrame(from) || from.value < 0 || !isFrame(length) || length.value <= 0 ||
          from.value + length.value > durationInFrames.value) {
        throw new BayaanError(`Invalid frame range for "${id}" in timeline.ts: check from and durationInFrames`);
      }
      ranges.set(id, { kind: name === 'scenes' ? 'scene' : 'act', from, durationInFrames: length });
    }
  }
  const beats: TimelineNumber[] = [];
  if (values.has('beats')) {
    const entries = values.get('beats');
    if (!Array.isArray(entries)) throw new BayaanError('timeline.ts must export a literal beats array');
    for (const [index, beat] of entries.entries()) {
      if (!isFrame(beat) || beat.value < 0 ||
          beat.value >= durationInFrames.value || beat.value <= (beats.at(-1)?.value ?? -1)) {
        throw new BayaanError(`Invalid timeline.ts beats[${index}]: expected unique, increasing frames inside the composition`);
      }
      beats.push(beat);
    }
  }
  return { fps: fps.value, durationInFrames, ranges, beats };
}

/** Read literal timing exports from a generated src/timeline.ts without executing TypeScript. */
export function parseAudioTimeline(source: string): AudioTimeline {
  const timeline = parseTimelineSource(source, false);
  const ranges: AudioTimeline['ranges'] = new Map();
  for (const [id, range] of timeline.ranges) {
    ranges.set(id, { from: range.from.value, durationInFrames: range.durationInFrames.value });
  }
  return { fps: timeline.fps, durationInFrames: timeline.durationInFrames.value, ranges };
}

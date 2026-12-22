import { BayaanError } from '../errors.js';

export interface AudioTimeline {
  fps: number;
  durationInFrames: number;
  ranges: Map<string, { from: number; durationInFrames: number }>;
}

// Only the scaffold's literal subset is data. Never load the project's modules,
// including for type information. Keep strings/comments opaque when finding exports.
function tokenize(source: string): string[] {
  if (source.length > 2_000_000) throw new BayaanError('timeline.ts is too large');
  const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`|[\w$]+(?:\.\d+)?|[^\s"'`]/y;
  const tokens: string[] = [];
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
    if (lineBreak && text === 'export' && tokens.length && tokens.at(-1) !== ';') tokens.push(';');
    lineBreak = false;
    if (tokens.length >= 250_000) throw new BayaanError('Too many tokens in timeline.ts');
    tokens.push(text);
  }
  return tokens;
}

const identifier = /^[a-zA-Z_$][\w$]*$/;
const decimal = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

function readExports(source: string): Map<string, unknown> {
  const tokens = tokenize(source);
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
    const sign = take('-') ? -1 : 1;
    if (!decimal.test(tokens[i] ?? '')) invalid('expected a literal');
    return sign * Number(tokens[i++]);
  }

  function typeAnnotation(array: boolean) {
    if (!array) return expect('number');
    take('readonly');
    if (!identifier.test(tokens[i] ?? '')) invalid('expected an array type');
    i++;
    expect('[');
    expect(']');
  }

  const closing = new Map([['{', '}'], ['[', ']'], ['(', ')']]);
  const stack: string[] = [];
  while (i < tokens.length) {
    const text = tokens[i++]!;
    if (closing.has(text)) stack.push(closing.get(text)!);
    if (['}', ']', ')'].includes(text) && stack.pop() !== text) invalid('unbalanced brackets');
    if (stack.length || text !== 'export' || (i > 1 && tokens[i - 2] !== ';') || !take('const')) continue;
    name = tokens[i++] ?? '';
    if (!['FPS', 'DURATION_IN_FRAMES', 'scenes', 'acts'].includes(name)) continue;
    if (values.has(name)) invalid('duplicate export');
    const array = name === 'scenes' || name === 'acts';
    if (take(':')) typeAnnotation(array);
    expect('=');
    values.set(name, literal());
    if (take('as')) expect('const');
    if (take('satisfies')) typeAnnotation(array);
    if (i < tokens.length) expect(';');
  }
  if (stack.length) invalid('unclosed brackets');
  return values;
}

/** Read literal timing exports from a generated src/timeline.ts without executing TypeScript. */
export function parseAudioTimeline(source: string): AudioTimeline {
  const values = readExports(source);
  const fps = values.get('FPS');
  const durationInFrames = values.get('DURATION_IN_FRAMES');
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new BayaanError('timeline.ts must export a positive literal FPS');
  }
  if (typeof durationInFrames !== 'number' || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0) {
    throw new BayaanError('timeline.ts must export a positive integer DURATION_IN_FRAMES');
  }

  const ranges: AudioTimeline['ranges'] = new Map();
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
      if (!Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(length) || length <= 0 ||
          from + length > durationInFrames) {
        throw new BayaanError(`Invalid frame range for "${id}" in timeline.ts: check from and durationInFrames`);
      }
      ranges.set(id, { from, durationInFrames: length });
    }
  }
  return { fps, durationInFrames, ranges };
}

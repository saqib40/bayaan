/**
 * Replaces line-breaking whitespace with spaces and drops other control characters. Used before
 * rendering untrusted paths or generated commands into a single-line report or shell suggestion.
 */
export function flattenText(value: string): string {
  return Array.from(value, (char) => {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\r' || char === '\n' || char === '\t') return ' ';
    return code < 0x20 || code === 0x7f ? '' : char;
  }).join('');
}

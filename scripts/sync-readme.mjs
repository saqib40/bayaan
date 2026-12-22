import { readFileSync, statSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const target = new URL('packages/cli/README.md', root);
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const source = read(new URL('README.md', root));
const repo = 'saqib40/bayaan';

// npm doesn't ship the repository's docs, examples or preview images. Resolve
// inline Markdown destinations, including images nested inside video links.
const body = source.replace(/\]\(([^)\s]+)\)/g, (original, href) => {
  if (/^(?:[a-z]+:|#)/i.test(href)) return original;
  const file = new URL(href, root);
  const kind = statSync(file).isDirectory() ? 'tree' : 'blob';
  const base = /\.(?:gif|png|jpe?g|webp|svg)$/i.test(file.pathname)
    ? `https://raw.githubusercontent.com/${repo}/main`
    : `https://github.com/${repo}/${kind}/main`;
  return `](${base}/${href})`;
});
const expected = `<!-- Generated from the root README.md by npm run readme:sync. -->\n\n${body}`;

if (process.argv.includes('--check')) {
  if (read(target) !== expected) {
    console.error('packages/cli/README.md is stale. Run npm run readme:sync and commit the result.');
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, expected);
}

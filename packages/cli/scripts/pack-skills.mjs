// prepack: copies the repo-root skills/ into packages/cli/skills/ so they ship in the npm tarball
// (`files` lists "skills"); postpack (`--clean`) removes the copy again. packages/cli/skills/ is gitignored.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../../skills/', import.meta.url));
const target = fileURLToPath(new URL('../skills/', import.meta.url));

rmSync(target, { recursive: true, force: true });
if (!process.argv.includes('--clean')) {
  if (!existsSync(source)) {
    console.error(`pack-skills: ${source} not found`);
    process.exit(1);
  }
  cpSync(source, target, { recursive: true });
}

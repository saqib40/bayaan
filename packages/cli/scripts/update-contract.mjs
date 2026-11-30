// Regenerates test/__contract__/cli-contract.json from the current CLI (see test/contract.test.ts).
import { spawnSync } from 'node:child_process';

const result = spawnSync('npx', ['vitest', 'run', 'test/contract.test.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, BAYAAN_CONTRACT_UPDATE: '1' },
});
process.exit(result.status ?? 1);

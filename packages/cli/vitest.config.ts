import { defineConfig } from 'vitest/config';

// `vitest --mode slow` (npm run test:slow) enables the BAYAAN_SLOW_TESTS integration tests, which install
// Remotion and pack the CLI; they run one file at a time because `npm pack` rebuilds dist/ under the others.
export default defineConfig(({ mode }) => ({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    ...(mode === 'slow' ? { env: { BAYAAN_SLOW_TESTS: '1' }, fileParallelism: false } : {}),
  },
}));

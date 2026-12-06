import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      // `json-summary` emits coverage/coverage-summary.json, which the test
      // spine's `.github/scripts/ci-test-report.mjs` (collectCoverage) reads and
      // lands in the Studio Neon `studio_coverage` table. Sense-only: additive
      // reporter output, no threshold change — the vitest floors below stay the
      // sole enforcement.
      reporter: ['text', 'lcov', 'json-summary'],
      thresholds: { lines: 90, functions: 90, branches: 85 },
      include: ['src/**'],
      // cli.ts is the 20-line stdio bin shim around buildServer(): it reads
      // process.env, prints one diagnostics line to stderr, and connects the
      // SDK's StdioServerTransport. Everything it delegates to is unit-tested
      // in-process; the shim itself is exercised end-to-end by the banked paid
      // proof (spawned over real stdio with raw JSON-RPC), which a vitest
      // worker cannot observe.
      exclude: ['src/**/*.test.ts', 'src/cli.ts'],
    },
  },
});

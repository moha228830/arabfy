import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Browser tests need Chromium and run in the `browser` service instead.
    exclude: ['test/**/*.browser.test.ts', '**/node_modules/**'],
    // Database tests share one Postgres; files run one after another so a test
    // that changes roles or settings cannot race another file.
    fileParallelism: false,
    // Builds the template database (bootstrap + migrations) once per run.
    globalSetup: ['test/support/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

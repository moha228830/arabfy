import { defineConfig } from 'vitest/config';

// Browser tests (`*.browser.test.ts`) drive real Chromium through Playwright.
// Run them in the `browser` compose service, which has Chromium installed.
export default defineConfig({
  test: {
    include: ['test/**/*.browser.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

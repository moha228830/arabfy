import { defineConfig } from 'vitest/config';

// Browser tests (`*.browser.test.ts`) drive real Chromium through Playwright.
// Run them in the `browser` compose service, which has Chromium installed.
export default defineConfig({
  test: {
    include: ['test/**/*.browser.test.ts'],
    fileParallelism: false,
    // The tests that use the shared database kits (test/support) clone this template, as in the unit run.
    globalSetup: ['test/support/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

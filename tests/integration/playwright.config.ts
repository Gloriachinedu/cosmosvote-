import { defineConfig } from '@playwright/test';

/**
 * Visual regression configuration.
 *
 * Baseline screenshots are stored in the repo under
 * `tests/integration/visual/__screenshots__` and are compared on every CI run.
 * Per-component thresholds can be configured via the `VISUAL_THRESHOLDS`
 * environment variable (JSON map of component name -> maxDiffPixelRatio), e.g.:
 *
 *   VISUAL_THRESHOLDS='{"ProposalCard":0.01,"Header":0.005}' npm run test:visual
 *
 * Defaults are defined in `tests/integration/visual/thresholds.ts`.
 */
const visualThresholds = process.env.VISUAL_THRESHOLDS ?? '{}';

export default defineConfig({
  testDir: 'tests/integration',
  // Visual tests live in their own directory so they can be run independently
  // (e.g. `npx playwright test --config tests/integration/playwright.config.ts --grep @visual`).
  testMatch: ['**/*.spec.ts'],
  snapshotDir: 'tests/integration/visual/__screenshots__',
  snapshotPathTemplate:
    '{snapshotDir}/{testFilePath}/{arg}{-projectName}{-snapshotSuffix}{ext}',
  expect: {
    toHaveScreenshot: {
      // Deterministic rendering: disable animations and hide the caret.
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      // Global default; per-component overrides are applied in the tests
      // using the thresholds map below.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2,
    },
  },
  use: {
    baseURL: 'http://localhost:5173',
    headless: true,
    viewport: { width: 1280, height: 720 },
    // Keep screenshots deterministic across machines.
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  // Expose the configurable per-component thresholds to the tests.
  metadata: {
    visualThresholds,
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  // Fail CI if pixel diff exceeds the configured threshold.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 0 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
});
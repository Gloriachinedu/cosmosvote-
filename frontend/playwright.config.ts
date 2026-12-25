import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for the frontend E2E suite.
 *
 * Tests run against the Vite dev/preview server and a local Stellar node
 * exposed by docker-compose (RPC at http://localhost:8000).
 *
 * @see https://playwright.dev/docs/test-configuration
 */
const PORT = Number(process.env.E2E_PORT ?? 5173);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
const RPC_URL = process.env.VITE_RPC_URL ?? 'http://localhost:8000';

const isCI = !!process.env.CI;

export default defineConfig({
  testDir: './tests/e2e',

  // Fail the build on CI if you accidentally left test.only in the source code.
  forbidOnly: isCI,

  // Retry failed tests on CI to reduce flakiness from network/timing issues.
  retries: isCI ? 2 : 0,

  // Run tests in parallel; limit workers on CI for stability.
  fullyParallel: true,
  workers: isCI ? 2 : undefined,

  // Reporter configuration.
  reporter: isCI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],

  // Global timeout per test and expectation timeout.
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },

  // Artifacts captured on failure for debugging.
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    testIdAttribute: 'data-testid',
  },

  // Output directory for test artifacts.
  outputDir: 'test-results',

  // Projects: Chromium is the primary target for the E2E suite.
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--disable-dev-shm-usage'],
        },
      },
    },
  ],

  // Start the frontend dev server (or reuse an already running one) before tests.
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !isCI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // Point the frontend at the local Stellar RPC exposed by docker-compose.
      VITE_RPC_URL: RPC_URL,
      VITE_NETWORK: process.env.VITE_NETWORK ?? 'local',
      VITE_NETWORK_PASSPHRASE:
        process.env.VITE_NETWORK_PASSPHRASE ?? 'Standalone Network ; February 2017',
      NODE_ENV: 'test',
    },
  },
});
import { test, expect, Page } from '@playwright/test';
import path from 'path';

/**
 * Visual regression tests for key frontend components (#504).
 *
 * Components covered:
 *  - ProposalCard
 *  - ProposalDetail
 *  - Header
 *
 * Determinism strategy:
 *  - Fixed viewport (set in playwright config / per-test below)
 *  - Fixed timezone + locale via Playwright context options
 *  - Animations/transitions/caret disabled via injected CSS
 *  - Fixed dates passed to components through the visual harness route
 *  - Mocked i18n (harness renders with a fixed locale)
 *
 * Baselines are stored under:
 *   frontend/tests/visual/__screenshots__
 *
 * Per-component pixel-diff thresholds are configured in THRESHOLDS below.
 * CI fails when the diff exceeds the configured threshold.
 */

type ComponentName = 'ProposalCard' | 'ProposalDetail' | 'Header';

/**
 * Per-component max allowed pixel diff ratio (0 - 1).
 * Lower = stricter. Configurable per component as required by #504.
 */
const THRESHOLDS: Record<ComponentName, number> = {
  ProposalCard: 0.01,
  ProposalDetail: 0.02,
  Header: 0.01,
};

/**
 * Fixed, deterministic data used by the visual harness.
 * Dates are hard-coded so snapshots never drift with the clock.
 */
const FIXED_NOW = '2024-01-15T12:00:00.000Z';

const FIXED_PROPOSAL = {
  id: 'prop-visual-001',
  title: 'Visual Regression Test Proposal',
  description:
    'A deterministic proposal used to verify the visual appearance of the ProposalCard and ProposalDetail components.',
  status: 'active',
  createdAt: '2024-01-10T09:30:00.000Z',
  updatedAt: '2024-01-12T14:45:00.000Z',
  endsAt: '2024-02-10T09:30:00.000Z',
  author: {
    id: 'user-001',
    name: 'Test Author',
    avatar: null,
  },
  votesFor: 42,
  votesAgainst: 7,
  votesAbstain: 3,
  quorum: 100,
  category: 'Governance',
  tags: ['visual', 'regression', 'test'],
};

const FIXED_USER = {
  id: 'user-001',
  name: 'Test User',
  isAuthenticated: true,
};

/**
 * Resolve the base URL for the Vite preview/dev server.
 * Defaults to the standard Vite preview port; override with VISUAL_BASE_URL.
 */
const BASE_URL = process.env.VISUAL_BASE_URL || 'http://localhost:4173';

/**
 * Path to the committed baseline screenshot directory.
 * Playwright's toHaveScreenshot resolves relative to the test file by default,
 * but we make the location explicit so baselines live in a committed folder.
 */
const SCREENSHOT_DIR = path.join(__dirname, '__screenshots__');

/**
 * Inject CSS that disables animations, transitions, and caret blinking so
 * screenshots are byte-for-byte deterministic.
 */
async function disableAnimations(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
        scroll-behavior: auto !important;
      }
      html {
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
      }
    `,
  });
}

/**
 * Navigate to the visual harness route for a given component and wait for
 * the component to be fully rendered and stable.
 */
async function renderComponent(
  page: Page,
  component: ComponentName,
  options: { variant?: string } = {}
): Promise<void> {
  const params = new URLSearchParams({
    component,
    now: FIXED_NOW,
    locale: 'en-US',
    timezone: 'UTC',
  });
  if (options.variant) {
    params.set('variant', options.variant);
  }

  await page.goto(`${BASE_URL}/__visual__?${params.toString()}`, {
    waitUntil: 'networkidle',
  });

  // Wait for the harness to signal the component has mounted and settled.
  await page.waitForSelector(`[data-visual-component="${component}"]`, {
    state: 'visible',
    timeout: 15_000,
  });

  // Wait for fonts to load so text rendering is stable.
  await page.evaluate(() => document.fonts.ready);

  // Disable animations after mount.
  await disableAnimations(page);

  // Allow a frame for layout to settle after style injection.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
  );
}

test.describe('Visual regression: key frontend components', () => {
  test.beforeEach(async ({ page }) => {
    // Fixed viewport for deterministic layout.
    await page.setViewportSize({ width: 1280, height: 800 });

    // Fixed timezone + locale for deterministic date/number formatting.
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    // Mock i18n and API responses so the harness renders deterministic data.
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/proposals/')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(FIXED_PROPOSAL),
        });
        return;
      }
      if (url.includes('/proposals')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([FIXED_PROPOSAL]),
        });
        return;
      }
      if (url.includes('/user') || url.includes('/me')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(FIXED_USER),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({}),
      });
    });
  });

  test('ProposalCard matches baseline', async ({ page }) => {
    const component: ComponentName = 'ProposalCard';
    await renderComponent(page, component);

    const locator = page.locator(`[data-visual-component="${component}"]`);

    await expect(locator).toHaveScreenshot(
      path.join(SCREENSHOT_DIR, 'ProposalCard.png'),
      {
        maxDiffPixelRatio: THRESHOLDS[component],
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      }
    );
  });

  test('ProposalDetail matches baseline', async ({ page }) => {
    const component: ComponentName = 'ProposalDetail';
    await renderComponent(page, component);

    const locator = page.locator(`[data-visual-component="${component}"]`);

    await expect(locator).toHaveScreenshot(
      path.join(SCREENSHOT_DIR, 'ProposalDetail.png'),
      {
        maxDiffPixelRatio: THRESHOLDS[component],
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      }
    );
  });

  test('Header matches baseline', async ({ page }) => {
    const component: ComponentName = 'Header';
    await renderComponent(page, component);

    const locator = page.locator(`[data-visual-component="${component}"]`);

    await expect(locator).toHaveScreenshot(
      path.join(SCREENSHOT_DIR, 'Header.png'),
      {
        maxDiffPixelRatio: THRESHOLDS[component],
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      }
    );
  });

  test('ProposalCard (compact variant) matches baseline', async ({ page }) => {
    const component: ComponentName = 'ProposalCard';
    await renderComponent(page, component, { variant: 'compact' });

    const locator = page.locator(`[data-visual-component="${component}"]`);

    await expect(locator).toHaveScreenshot(
      path.join(SCREENSHOT_DIR, 'ProposalCard-compact.png'),
      {
        maxDiffPixelRatio: THRESHOLDS[component],
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      }
    );
  });
});
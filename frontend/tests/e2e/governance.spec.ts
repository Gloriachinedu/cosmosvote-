import { test, expect, Page, BrowserContext } from '@playwright/test';

/**
 * End-to-end governance journey tests.
 *
 * These specs exercise the full user journey against a local Stellar node
 * (started via Docker Compose) with deterministic contract state seeded by
 * the global setup. Where a browser wallet extension is unavailable, a
 * lightweight wallet provider is injected onto `window` before the app boots.
 */

const SEEDED_PROPOSALS = [
  {
    id: '1',
    title: 'Increase validator rewards',
    description: 'Proposal to increase validator rewards by 10%.',
    status: 'Active',
    votesFor: 120,
    votesAgainst: 30,
  },
  {
    id: '2',
    title: 'Treasury allocation for audits',
    description: 'Allocate treasury funds for a security audit.',
    status: 'Active',
    votesFor: 80,
    votesAgainst: 20,
  },
  {
    id: '3',
    title: 'Protocol fee adjustment',
    description: 'Reduce protocol fees to attract more liquidity.',
    status: 'Closed',
    votesFor: 200,
    votesAgainst: 150,
  },
];

const TEST_WALLET_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * Injects a deterministic mock wallet provider into the page so tests can
 * run without a real browser extension. The provider mimics the subset of
 * the wallet API the frontend relies on.
 */
async function injectMockWallet(page: Page, options?: { failConnect?: boolean }) {
  await page.addInitScript(
    ({ address, failConnect }) => {
      const listeners: Record<string, Array<(payload: unknown) => void>> = {};

      const mockProvider = {
        isConnected: false,
        publicKey: null as string | null,
        async connect() {
          if (failConnect) {
            throw new Error('User rejected the connection request');
          }
          this.isConnected = true;
          this.publicKey = address;
          (listeners['connect'] || []).forEach((cb) => cb({ publicKey: address }));
          return { publicKey: address };
        },
        async disconnect() {
          this.isConnected = false;
          this.publicKey = null;
          (listeners['disconnect'] || []).forEach((cb) => cb(null));
        },
        async signTransaction(tx: string) {
          if (!this.isConnected) {
            throw new Error('Wallet not connected');
          }
          // Deterministic signature stub for local node tests.
          return { signedTx: tx, signature: 'mock-signature' };
        },
        on(event: string, cb: (payload: unknown) => void) {
          listeners[event] = listeners[event] || [];
          listeners[event].push(cb);
        },
        off(event: string, cb: (payload: unknown) => void) {
          listeners[event] = (listeners[event] || []).filter((fn) => fn !== cb);
        },
      };

      (window as unknown as Record<string, unknown>).__MOCK_WALLET__ = mockProvider;
      (window as unknown as Record<string, unknown>).freighter = mockProvider;
      (window as unknown as Record<string, unknown>).stellarWallet = mockProvider;
    },
    { address: TEST_WALLET_ADDRESS, failConnect: options?.failConnect ?? false },
  );
}

/**
 * Seeds deterministic proposal state into the local node / app cache so the
 * proposal list and detail views render predictable data.
 */
async function seedProposalState(page: Page) {
  await page.addInitScript((proposals) => {
    try {
      window.localStorage.setItem('e2e:proposals', JSON.stringify(proposals));
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }, SEEDED_PROPOSALS);
}

test.describe('Governance E2E journey', () => {
  let context: BrowserContext;

  test.beforeEach(async ({ browser }) => {
    context = await browser.newContext();
  });

  test.afterEach(async () => {
    await context.close();
  });

  test('opens wallet connect modal and lists wallet options', async () => {
    const page = await context.newPage();
    await injectMockWallet(page);
    await seedProposalState(page);

    await page.goto('/');

    const connectButton = page.getByRole('button', { name: /connect wallet/i });
    await expect(connectButton).toBeVisible();
    await connectButton.click();

    const modal = page.getByRole('dialog', { name: /connect wallet/i });
    await expect(modal).toBeVisible();

    // Wallet options should be listed.
    await expect(modal.getByText(/freighter/i)).toBeVisible();
    await expect(modal.getByText(/stellar wallet/i)).toBeVisible();

    // Selecting a wallet connects and closes the modal.
    await modal.getByRole('button', { name: /freighter/i }).click();
    await expect(modal).toBeHidden();

    // Connected address should be surfaced in the header.
    await expect(page.getByText(TEST_WALLET_ADDRESS.slice(0, 6))).toBeVisible();
  });

  test('shows error handling when wallet connection is rejected', async () => {
    const page = await context.newPage();
    await injectMockWallet(page, { failConnect: true });
    await seedProposalState(page);

    await page.goto('/');

    await page.getByRole('button', { name: /connect wallet/i }).click();

    const modal = page.getByRole('dialog', { name: /connect wallet/i });
    await expect(modal).toBeVisible();

    await modal.getByRole('button', { name: /freighter/i }).click();

    // Error message should be displayed and modal remains open.
    await expect(modal.getByText(/rejected|failed|error/i)).toBeVisible();
    await expect(modal).toBeVisible();
  });

  test('loads proposal list and renders proposal cards', async () => {
    const page = await context.newPage();
    await injectMockWallet(page);
    await seedProposalState(page);

    await page.goto('/proposals');

    const list = page.getByTestId('proposal-list');
    await expect(list).toBeVisible();

    const cards = page.getByTestId('proposal-card');
    await expect(cards).toHaveCount(SEEDED_PROPOSALS.length);

    for (const proposal of SEEDED_PROPOSALS) {
      const card = page
        .getByTestId('proposal-card')
        .filter({ hasText: proposal.title });
      await expect(card).toBeVisible();
      await expect(card.getByText(proposal.status)).toBeVisible();
    }
  });

  test('submits a vote from ProposalDetail and shows updated tally', async () => {
    const page = await context.newPage();
    await injectMockWallet(page);
    await seedProposalState(page);

    await page.goto('/proposals');

    const target = SEEDED_PROPOSALS[0];
    const card = page
      .getByTestId('proposal-card')
      .filter({ hasText: target.title });
    await expect(card).toBeVisible();
    await card.click();

    // Navigate to detail view.
    await expect(page).toHaveURL(new RegExp(`/proposals/${target.id}`));

    const detail = page.getByTestId('proposal-detail');
    await expect(detail).toBeVisible();
    await expect(detail.getByText(target.title)).toBeVisible();

    // Capture the initial "for" tally.
    const forTally = detail.getByTestId('votes-for');
    await expect(forTally).toBeVisible();
    const initialForText = await forTally.textContent();
    const initialFor = Number((initialForText || '0').replace(/[^0-9]/g, ''));

    // Connect wallet if not already connected.
    const connectButton = page.getByRole('button', { name: /connect wallet/i });
    if (await connectButton.isVisible().catch(() => false)) {
      await connectButton.click();
      const modal = page.getByRole('dialog', { name: /connect wallet/i });
      await modal.getByRole('button', { name: /freighter/i }).click();
      await expect(modal).toBeHidden();
    }

    // Submit a "for" vote.
    const voteForButton = detail.getByRole('button', { name: /vote for/i });
    await expect(voteForButton).toBeVisible();
    await voteForButton.click();

    // Confirmation should be shown.
    await expect(
      page.getByText(/vote submitted|vote recorded|success/i),
    ).toBeVisible();

    // Tally should be updated.
    await expect
      .poll(async () => {
        const text = await forTally.textContent();
        return Number((text || '0').replace(/[^0-9]/g, ''));
      })
      .toBeGreaterThan(initialFor);
  });
});
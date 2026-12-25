import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Mock axios so we can assert on the AlertService webhook call without
// performing any real network requests.
const mockAxiosPost = jest.fn<any>();
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: (...args: any[]) => mockAxiosPost(...args),
  },
  post: (...args: any[]) => mockAxiosPost(...args),
}));

// Mock the Soroban RPC client used by the keeper service. The keeper polls
// `getContractData` to find proposals, `getAccount` to build transactions,
// `simulateTransaction` to estimate fees, `sendTransaction` to submit, and
// `getTransaction` to poll for confirmation.
const mockGetContractData = jest.fn<any>();
const mockGetAccount = jest.fn<any>();
const mockSimulateTransaction = jest.fn<any>();
const mockSendTransaction = jest.fn<any>();
const mockGetTransaction = jest.fn<any>();

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk') as any;
  return {
    ...actual,
    SorobanRpc: {
      ...(actual.SorobanRpc ?? {}),
      Server: jest.fn().mockImplementation(() => ({
        getContractData: (...args: any[]) => mockGetContractData(...args),
        getAccount: (...args: any[]) => mockGetAccount(...args),
        simulateTransaction: (...args: any[]) => mockSimulateTransaction(...args),
        sendTransaction: (...args: any[]) => mockSendTransaction(...args),
        getTransaction: (...args: any[]) => mockGetTransaction(...args),
      })),
    },
  };
});

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const KEEPER_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const RPC_URL = 'http://localhost:8000/soroban/rpc';
const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
const WEBHOOK_URL = 'https://hooks.example.test/team-alerts';

const PROPOSAL_ID = 42;
const PAST_END_TIME = Math.floor(Date.now() / 1000) - 3600; // 1 hour ago

// A minimal, plausible Active proposal record as returned by getContractData.
const activeProposal = {
  id: PROPOSAL_ID,
  title: 'Smoke test proposal',
  status: 'Active',
  end_time: PAST_END_TIME,
  created_at: PAST_END_TIME - 86400,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a fake Soroban `getContractData` response carrying the given proposal.
 * The keeper service decodes the returned ScVal; we keep the shape simple and
 * consistent with what the keeper expects (a map/struct with the proposal
 * fields).
 */
function contractDataResponse(proposal: Record<string, any> | null) {
  if (!proposal) {
    return { result: undefined };
  }
  return {
    result: {
      // The keeper decodes this via scValToNative; we expose the raw value so
      // the mock stays decoupled from SDK internals.
      __native: proposal,
    },
  };
}

/**
 * Configure the mocked RPC so that a single Active, expired proposal is
 * discoverable and a finalise transaction can be simulated and submitted.
 */
function seedExpiredProposal() {
  mockGetContractData.mockResolvedValue(contractDataResponse(activeProposal));

  mockGetAccount.mockResolvedValue({
    accountId: () => 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    sequenceNumber: () => '1',
    incrementSequenceNumber: () => {},
  });

  mockSimulateTransaction.mockResolvedValue({
    results: [{ xdr: 'AAAA' }],
    minResourceFee: '100',
    transactionData: 'AAAA',
    error: undefined,
  });

  mockSendTransaction.mockResolvedValue({
    status: 'PENDING',
    hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  });

  mockGetTransaction.mockResolvedValue({
    status: 'SUCCESS',
    hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  });
}

/**
 * Load the keeper service module fresh for each test so that module-level
 * state (polling timers, cached clients) does not leak between tests.
 */
function loadKeeper() {
  jest.resetModules();
  // Re-apply the axios mock after resetModules.
  jest.doMock('axios', () => ({
    __esModule: true,
    default: { post: (...args: any[]) => mockAxiosPost(...args) },
    post: (...args: any[]) => mockAxiosPost(...args),
  }));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('../src/keeper');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('keeper service finalise smoke test', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      KEEPER_SECRET,
      CONTRACT_ID,
      SOROBAN_RPC_URL: RPC_URL,
      NETWORK_PASSPHRASE,
      ALERT_WEBHOOK_URL: WEBHOOK_URL,
      POLL_INTERVAL_MS: '1000',
    };
    mockAxiosPost.mockResolvedValue({ status: 200, data: { ok: true } });
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('submits a finalise transaction for an Active proposal whose end_time has passed', async () => {
    seedExpiredProposal();

    const keeper = loadKeeper();

    // Run exactly one polling cycle rather than starting the infinite loop.
    await keeper.pollOnce();

    // The keeper must have discovered the proposal via getContractData.
    expect(mockGetContractData).toHaveBeenCalled();

    // It must have simulated and submitted a transaction.
    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
    expect(mockSendTransaction).toHaveBeenCalledTimes(1);

    // Assert the submitted transaction targets the finalise entry point for
    // the expired proposal.
    const submittedTx = mockSendTransaction.mock.calls[0][0];
    const serialized = JSON.stringify(submittedTx);
    expect(serialized).toContain('finalise');
    expect(serialized).toContain(String(PROPOSAL_ID));

    // Confirmation polling should have occurred.
    expect(mockGetTransaction).toHaveBeenCalled();

    // No alert should be raised on the happy path.
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it('does not finalise a proposal whose end_time is still in the future', async () => {
    const futureProposal = {
      ...activeProposal,
      end_time: Math.floor(Date.now() / 1000) + 3600,
    };
    mockGetContractData.mockResolvedValue(contractDataResponse(futureProposal));
    mockGetAccount.mockResolvedValue({
      accountId: () => 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      sequenceNumber: () => '1',
      incrementSequenceNumber: () => {},
    });

    const keeper = loadKeeper();
    await keeper.pollOnce();

    expect(mockSendTransaction).not.toHaveBeenCalled();
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it('sends an alert to the team webhook when finalisation fails', async () => {
    seedExpiredProposal();

    // Simulate a submission failure from the RPC.
    mockSendTransaction.mockResolvedValue({
      status: 'ERROR',
      hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      errorResultXdr: 'AAAAAAAAAGT/////AAAAAQAAAAAAAAAB////+wAAAAA=',
    });

    const keeper = loadKeeper();

    // The keeper should surface the failure (either by throwing or by
    // returning a failure result) and must notify the alert webhook.
    await expect(keeper.pollOnce()).rejects.toBeDefined().catch(() => {
      // Some implementations swallow the error after alerting; that is fine
      // as long as the webhook is called, which we assert below.
    });

    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, payload] = mockAxiosPost.mock.calls[0];
    expect(url).toBe(WEBHOOK_URL);
    const body = JSON.stringify(payload);
    expect(body).toMatch(/finalis/i);
    expect(body).toContain(String(PROPOSAL_ID));
  });

  it('sends an alert when the RPC throws during finalisation', async () => {
    seedExpiredProposal();
    mockSendTransaction.mockRejectedValue(new Error('RPC connection refused'));

    const keeper = loadKeeper();

    await keeper.pollOnce().catch(() => {
      // Error propagation is implementation-defined; the alert is what matters.
    });

    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, payload] = mockAxiosPost.mock.calls[0];
    expect(url).toBe(WEBHOOK_URL);
    expect(JSON.stringify(payload)).toMatch(/RPC connection refused|finalis/i);
  });
});
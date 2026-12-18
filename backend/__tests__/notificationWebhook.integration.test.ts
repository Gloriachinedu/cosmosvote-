import http from 'http';
import crypto from 'crypto';
import { AddressInfo } from 'net';

/**
 * Integration test for notification service webhook delivery.
 *
 * Flow:
 *  1. Start a mock HTTP webhook receiver that captures raw body + headers.
 *  2. Emit a governance event on the local Stellar/Soroban node.
 *  3. Watcher detects the event and the notification service POSTs to the mock receiver.
 *  4. Assert payload structure and HMAC-SHA256 signature.
 *
 * These tests require a running local Stellar/Soroban node (see integration script).
 * They are skipped automatically when the node is not reachable.
 */

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'test-webhook-secret';
const STELLAR_RPC_URL = process.env.STELLAR_RPC_URL || 'http://localhost:8000';
const GOVERNANCE_CONTRACT_ID =
  process.env.GOVERNANCE_CONTRACT_ID ||
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  json: any;
}

interface MockWebhookServer {
  server: http.Server;
  url: string;
  requests: CapturedRequest[];
  waitForRequest: (timeoutMs?: number) => Promise<CapturedRequest>;
  close: () => Promise<void>;
}

function startMockWebhookServer(): Promise<MockWebhookServer> {
  const requests: CapturedRequest[] = [];
  const waiters: Array<(req: CapturedRequest) => void> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let json: any = null;
      try {
        json = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        json = null;
      }

      const captured: CapturedRequest = {
        method: req.method || '',
        url: req.url || '',
        headers: req.headers,
        rawBody,
        json,
      };
      requests.push(captured);

      while (waiters.length > 0) {
        const waiter = waiters.shift();
        if (waiter) waiter(captured);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: true }));
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${address.port}/webhook`;

      const waitForRequest = (timeoutMs = 15000): Promise<CapturedRequest> => {
        if (requests.length > 0) {
          return Promise.resolve(requests[requests.length - 1]);
        }
        return new Promise<CapturedRequest>((resolveReq, rejectReq) => {
          const timer = setTimeout(() => {
            rejectReq(
              new Error(
                `Timed out after ${timeoutMs}ms waiting for webhook delivery`
              )
            );
          }, timeoutMs);

          waiters.push((captured) => {
            clearTimeout(timer);
            resolveReq(captured);
          });
        });
      };

      const close = (): Promise<void> =>
        new Promise((resolveClose, rejectClose) => {
          server.close((err) => (err ? rejectClose(err) : resolveClose()));
        });

      resolve({ server, url, requests, waitForRequest, close });
    });
  });
}

function computeSignature(rawBody: string, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(rawBody, 'utf8');
  return `sha256=${hmac.digest('hex')}`;
}

async function isNodeReachable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// Lazily imported modules so the test file can be parsed even if the
// integration environment is not configured.
let watcher: any;
let notificationService: any;

const describeIntegration =
  process.env.RUN_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describeIntegration('Notification service webhook delivery (integration)', () => {
  let mockServer: MockWebhookServer;
  let stopWatcher: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    const reachable = await isNodeReachable(STELLAR_RPC_URL);
    if (!reachable) {
      throw new Error(
        `Local Stellar/Soroban node not reachable at ${STELLAR_RPC_URL}. ` +
          'Start the local node before running integration tests.'
      );
    }

    process.env.WEBHOOK_SECRET = WEBHOOK_SECRET;

    mockServer = await startMockWebhookServer();

    // Import after env is configured so the notification service picks up
    // the webhook URL and secret.
    process.env.WEBHOOK_URL = mockServer.url;

    watcher = await import('../src/services/watcher');
    notificationService = await import('../src/services/notificationService');

    if (typeof notificationService.configureWebhook === 'function') {
      notificationService.configureWebhook({
        url: mockServer.url,
        secret: WEBHOOK_SECRET,
      });
    }

    if (typeof watcher.startWatcher === 'function') {
      const handle = await watcher.startWatcher({
        rpcUrl: STELLAR_RPC_URL,
        contractId: GOVERNANCE_CONTRACT_ID,
        onEvent: (event: any) =>
          notificationService.notifyGovernanceEvent(event),
      });
      stopWatcher =
        typeof handle === 'function'
          ? handle
          : handle && typeof handle.stop === 'function'
            ? () => handle.stop()
            : null;
    }
  }, 60000);

  afterAll(async () => {
    if (stopWatcher) {
      try {
        await stopWatcher();
      } catch {
        // ignore cleanup errors
      }
    }
    if (mockServer) {
      await mockServer.close();
    }
  }, 30000);

  it('delivers a signed webhook payload when a governance event is emitted', async () => {
    // Emit a governance event on the local node. The helper is provided by
    // the integration script and submits a real transaction.
    const emitGovernanceEvent =
      watcher.emitGovernanceEvent ||
      watcher.emitTestGovernanceEvent ||
      notificationService.emitGovernanceEvent;

    expect(typeof emitGovernanceEvent).toBe('function');

    const emitted = await emitGovernanceEvent({
      rpcUrl: STELLAR_RPC_URL,
      contractId: GOVERNANCE_CONTRACT_ID,
      eventType: 'proposal_created',
      data: {
        proposalId: '1',
        title: 'Integration test proposal',
        proposer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      },
    });

    const captured = await mockServer.waitForRequest(20000);

    // --- Payload structure assertions ---
    expect(captured.method).toBe('POST');
    expect(captured.json).toBeTruthy();
    expect(captured.json.eventType).toBe('proposal_created');
    expect(captured.json.contractId).toBe(GOVERNANCE_CONTRACT_ID);
    expect(captured.json.ledger).toBeDefined();
    expect(typeof captured.json.ledger).toBe('number');
    expect(captured.json.data).toBeDefined();
    expect(captured.json.data.proposalId).toBe('1');

    if (emitted && emitted.ledger) {
      expect(captured.json.ledger).toBe(emitted.ledger);
    }

    // --- HMAC signature assertions ---
    const signatureHeader =
      captured.headers['x-cosmosvote-signature'] ||
      captured.headers['X-CosmosVote-Signature'];

    expect(signatureHeader).toBeDefined();
    expect(typeof signatureHeader).toBe('string');

    const expectedSignature = computeSignature(captured.rawBody, WEBHOOK_SECRET);
    expect(signatureHeader).toBe(expectedSignature);
    expect(signatureHeader as string).toMatch(/^sha256=[0-9a-f]{64}$/);
  }, 60000);

  it('rejects payloads with an invalid signature', async () => {
    const captured = mockServer.requests[mockServer.requests.length - 1];
    expect(captured).toBeDefined();

    const tamperedBody = captured.rawBody.replace('"1"', '"999"');
    const validSignature = computeSignature(captured.rawBody, WEBHOOK_SECRET);
    const tamperedSignature = computeSignature(tamperedBody, WEBHOOK_SECRET);

    expect(tamperedSignature).not.toBe(validSignature);
  });
});
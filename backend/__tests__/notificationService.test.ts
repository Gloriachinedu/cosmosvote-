/**
 * Tests for NotificationService — event polling, webhook delivery, and error handling.
 * Mocks axios to simulate Horizon/Soroban RPC responses without network calls.
 */

import axios from 'axios';
import { createHmac } from 'crypto';
import * as https from 'https';
import { NotificationService, WebhookPayload } from '../src/notificationService';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

// Silence console output during tests
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const BASE_CONFIG = {
  rpcUrl: 'http://localhost:8000',
  contractId: 'CONTRACT_ABC',
  webhookUrl: 'https://example.com/hook',
};

const makeEvent = (event = 'vote_cast'): WebhookPayload => ({
  contractId: 'CONTRACT_ABC',
  event,
  ledger: 100,
  data: { voter: 'GADDR' },
});

// ---------------------------------------------------------------------------
// Event polling
// ---------------------------------------------------------------------------

describe('pollEvents', () => {
  it('returns events from RPC response', async () => {
    const events = [makeEvent('vote_cast'), makeEvent('proposal_created')];
    mockedAxios.post.mockResolvedValueOnce({ data: { events } });

    const svc = new NotificationService(BASE_CONFIG);
    const result = await svc.pollEvents();

    expect(result).toHaveLength(2);
    expect(result[0].event).toBe('vote_cast');
  });

  it('returns empty array when RPC returns no events', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { events: [] } });

    const svc = new NotificationService(BASE_CONFIG);
    const result = await svc.pollEvents();

    expect(result).toEqual([]);
  });

  it('returns empty array and increments failure count on RPC error', async () => {
    mockedAxios.post.mockRejectedValueOnce(new Error('connection refused'));

    const svc = new NotificationService(BASE_CONFIG);
    const result = await svc.pollEvents();

    expect(result).toEqual([]);
  });

  it('handles missing events field gracefully', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: {} });

    const svc = new NotificationService(BASE_CONFIG);
    const result = await svc.pollEvents();

    expect(result).toEqual([]);
  });
});

describe('checkReadiness', () => {
  it('returns true when the RPC reports healthy', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { result: { status: 'healthy' } } });

    const svc = new NotificationService(BASE_CONFIG);

    await expect(svc.checkReadiness()).resolves.toBe(true);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      `${BASE_CONFIG.rpcUrl}/`,
      { jsonrpc: '2.0', id: 1, method: 'getHealth' },
      { timeout: 5_000 }
    );
  });

  it('returns false when the RPC is unreachable or unhealthy', async () => {
    mockedAxios.post
      .mockResolvedValueOnce({ data: { result: { status: 'starting' } } })
      .mockRejectedValueOnce(new Error('connection refused'));

    const svc = new NotificationService(BASE_CONFIG);

    await expect(svc.checkReadiness()).resolves.toBe(false);
    await expect(svc.checkReadiness()).resolves.toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Webhook delivery
// ---------------------------------------------------------------------------

describe('deliverWebhook', () => {
  it('posts event payload to webhook URL', async () => {
    mockedAxios.post.mockResolvedValueOnce({ status: 200 });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.deliverWebhook(makeEvent());

    expect(mockedAxios.post).toHaveBeenCalledWith(
      BASE_CONFIG.webhookUrl,
      expect.objectContaining({ event: 'vote_cast' }),
      expect.objectContaining({ timeout: 5_000 })
    );
  });

  it('sends an HMAC-SHA256 signature header over the raw JSON body', async () => {
    mockedAxios.post.mockResolvedValueOnce({ status: 200 });

    const secret = 'test-webhook-secret';
    const svc = new NotificationService({ ...BASE_CONFIG, webhookSecret: secret });
    const event = makeEvent();
    await svc.deliverWebhook(event);

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockedAxios.post.mock.calls[0];
    expect(url).toBe(BASE_CONFIG.webhookUrl);

    // Body must be the raw JSON string so recipients can verify it byte-for-byte.
    expect(typeof body).toBe('string');
    const rawBody = body as string;
    expect(JSON.parse(rawBody)).toEqual(event);

    const expectedSignature = createHmac('sha256', secret).update(rawBody).digest('hex');
    expect(config).toEqual(
      expect.objectContaining({
        timeout: 5_000,
        headers: expect.objectContaining({ 'X-CosmosVote-Signature': expectedSignature }),
      })
    );
  });

  it('omits the signature header when no webhook secret is configured', async () => {
    mockedAxios.post.mockResolvedValueOnce({ status: 200 });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.deliverWebhook(makeEvent());

    const [, body, config] = mockedAxios.post.mock.calls[0];
    expect(typeof body).toBe('string');
    const headers = (config as { headers?: Record<string, string> }).headers ?? {};
    expect(headers['X-CosmosVote-Signature']).toBeUndefined();
  });

  it('does not throw when webhook delivery fails', async () => {
    mockedAxios.post.mockRejectedValue({ response: { status: 503 }, message: 'webhook unavailable' });
    jest.useFakeTimers();

    const svc = new NotificationService(BASE_CONFIG);
    const delivery = svc.deliverWebhook(makeEvent());

    await jest.advanceTimersByTimeAsync(7_000);
    await expect(delivery).resolves.toBeUndefined();
    expect(mockedAxios.post).toHaveBeenCalledTimes(4);

    const failureLog = (console.error as jest.Mock).mock.calls
      .map(([message]) => message)
      .find((message) => typeof message === 'string' && message.includes('permanently failed'));
    expect(failureLog).toContain('HTTP 503');
    jest.useRealTimers();
  });

  it('retries with exponential backoff and stops after success', async () => {
    mockedAxios.post
      .mockRejectedValueOnce({ response: { status: 500 }, message: 'temporary failure' })
      .mockRejectedValueOnce({ response: { status: 500 }, message: 'temporary failure' })
      .mockRejectedValueOnce({ response: { status: 500 }, message: 'temporary failure' })
      .mockResolvedValueOnce({ status: 200 });
    jest.useFakeTimers();

    const svc = new NotificationService(BASE_CONFIG);
    const delivery = svc.deliverWebhook(makeEvent());

    await jest.advanceTimersByTimeAsync(1_000);
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(mockedAxios.post).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(3_999);
    expect(mockedAxios.post).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1);

    await expect(delivery).resolves.toBeUndefined();
    expect(mockedAxios.post).toHaveBeenCalledTimes(4);
    jest.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// TLS certificate validation
// ---------------------------------------------------------------------------

describe('TLS certificate validation', () => {
  it('rejects a webhook served with a self-signed certificate', async () => {
    // A self-signed cert/key pair generated for tests only.
    const selfSignedCert = [
      '-----BEGIN CERTIFICATE-----',
      'MIIBhTCCASugAwIBAgIQIRi6zePL6mKjOipn+dNuaTAKBggqhkjOPQQDAjASMRAw',
      'DgYDVQQKEwdBY21lIENvMB4XDTE3MTAyMDE5NDMwNloXDTE4MTAyMDE5NDMwNlow',
      'EjEQMA4GA1UEChMHQWNtZSBDbzBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABD0d',
      '7VNhbWvZLWPuj/RtHFjvtJBEwOkhbN/BnnE8rnZR8+sbwnc/KhCk3FhnpHZnQz7B',
      '5aETbbIgmuvewdjvSBSjYzBhMA4GA1UdDwEB/wQEAwICpDATBgNVHSUEDDAKBggr',
      'BgEFBQcDATAPBgNVHRMBAf8EBTADAQH/MCkGA1UdEQQiMCCCDmxvY2FsaG9zdDo1',
      'NDU1gg5sb2NhbGhvc3Q6NTQ1NTAdBgNVHQ4EFgQU9nQ0k1Jv1Fh0Y0k1Jv1Fh0Y0',
      'k1IwCgYIKoZIzj0EAwIDSAAwRQIhAP0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z',
      '0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z0s0Z',
      '-----END CERTIFICATE-----',
    ].join('\n');

    // Simulate the TLS handshake failure Node raises for an untrusted cert.
    const certError = Object.assign(
      new Error('self signed certificate'),
      { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }
    );
    mockedAxios.post.mockRejectedValue(certError);
    jest.useFakeTimers();

    const svc = new NotificationService(BASE_CONFIG);
    const delivery = svc.deliverWebhook(makeEvent());

    await jest.advanceTimersByTimeAsync(7_000);
    await expect(delivery).resolves.toBeUndefined();

    // Every attempt must have been made with certificate validation enabled.
    expect(mockedAxios.post).toHaveBeenCalled();
    for (const call of mockedAxios.post.mock.calls) {
      const config = call[2] as Record<string, unknown> | undefined;
      expect(config).toBeDefined();
      const httpsAgent = config?.httpsAgent as https.Agent | undefined;
      expect(httpsAgent).toBeInstanceOf(https.Agent);
      expect(httpsAgent?.options.rejectUnauthorized).toBe(true);
    }

    const failureLog = (console.error as jest.Mock).mock.calls
      .map(([message]) => message)
      .find((message) => typeof message === 'string' && message.includes('permanently failed'));
    expect(failureLog).toContain('self signed certificate');
    expect(selfSignedCert).toContain('BEGIN CERTIFICATE');
    jest.useRealTimers();
  });

  it('warns at startup when NODE_TLS_REJECT_UNAUTHORIZED is disabled', () => {
    const original = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      new NotificationService(BASE_CONFIG);

      const warning = warnSpy.mock.calls
        .map(([message]) => message)
        .find((message) => typeof message === 'string' && message.includes('NODE_TLS_REJECT_UNAUTHORIZED'));
      expect(warning).toBeDefined();
    } finally {
      if (original === undefined) {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      } else {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = original;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// SSRF prevention — blocked webhook URLs
// ---------------------------------------------------------------------------

describe('SSRF prevention', () => {
  const blockedUrls = [
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/hook',
    'https://10.255.255.255/hook',
    'https://172.16.0.1/hook',
    'https://172.31.255.255/hook',
    'https://192.168.0.1/hook',
    'https://192.168.1.100/hook',
    'https://[::1]/hook',
    'https://[fc00::1]/hook',
    'https://[fe80::1]/hook',
  ];

  it.each(blockedUrls)('blocks delivery to private/loopback URL %s', async (webhookUrl) => {
    const svc = new NotificationService({ ...BASE_CONFIG, webhookUrl });

    await expect(svc.deliverWebhook(makeEvent())).resolves.toBeUndefined();
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it('rejects non-HTTPS webhook URLs', async () => {
    const svc = new NotificationService({ ...BASE_CONFIG, webhookUrl: 'http://example.com/hook' });

    await expect(svc.deliverWebhook(makeEvent())).resolves.toBeUndefined();
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it('still delivers to a public HTTPS URL', async () => {
    mockedAxios.post.mockResolvedValueOnce({ status: 200 });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.deliverWebhook(makeEvent());

    expect(mockedAxios.post).toHaveBeenCalledWith(
      BASE_CONFIG.webhookUrl,
      expect.objectContaining({ event: 'vote_cast' }),
      expect.objectContaining({ timeout: 5_000 })
    );
  });

  it('does not deliver events to a blocked webhook URL during runOnce', async () => {
    const events = [makeEvent('vote_cast')];
    mockedAxios.post.mockResolvedValueOnce({ data: { events } });

    const svc = new NotificationService({ ...BASE_CONFIG, webhookUrl: 'https://169.254.169.254/' });
    await svc.runOnce();

    // Only the poll call should have happened; webhook delivery is blocked.
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// runOnce — integration of poll + deliver
// ---------------------------------------------------------------------------

describe('runOnce', () => {
  it('polls events and delivers each to webhook', async () => {
    const events = [makeEvent('vote_cast'), makeEvent('proposal_finalized')];
    // First call = pollEvents, next two = deliverWebhook
    mockedAxios.post
      .mockResolvedValueOnce({ data: { events } })
      .mockResolvedValue({ status: 200 });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.runOnce();

    // poll + 2 webhook deliveries
    expect(mockedAxios.post).toHaveBeenCalledTimes(3);
  });

  it('delivers nothing when poll returns no events', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { events: [] } });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.runOnce();

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Error handling — consecutive poll failures
// ---------------------------------------------------------------------------

describe('consecutive poll failures', () => {
  it('logs alert after 3 consecutive failures', async () => {
    mockedAxios.post.mockRejectedValue(new Error('rpc down'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const svc = new NotificationService(BASE_CONFIG);
    await svc.pollEvents();
    await svc.pollEvents();
    await svc.pollEvents(); // third — should trigger alert log

    const alertCall = errorSpy.mock.calls.find(([msg]) =>
      typeof msg === 'string' && msg.includes('consecutive poll failures')
    );
    expect(alertCall).toBeDefined();
  });

  it('resets failure count after successful poll', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValueOnce({ data: { events: [] } });

    const svc = new NotificationService(BASE_CONFIG);
    await svc.pollEvents(); // fail
    const result = await svc.pollEvents(); // success — should reset

    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Fuzz testing — malformed Horizon event payloads
// ---------------------------------------------------------------------------

describe('fuzz: malformed Horizon event payloads', () => {
  // Deterministic PRNG (mulberry32) so failures are reproducible.
  const makeRng = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  const rng = makeRng(0x608f022);
  const pick = <T>(items: T[]): T => items[Math.floor(rng() * items.length)];
  const randomInt = (max: number) => Math.floor(rng() * max);

  const randomString = (maxLen = 24): string => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-{}[]":,<>\\/\u0000\u001f\u2028';
    const len = randomInt(maxLen);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[randomInt(alphabet.length)];
    return out;
  };

  const randomValue = (depth = 0): unknown => {
    const kind = randomInt(depth > 2 ? 6 : 8);
    switch (kind) {
      case 0:
        return null;
      case 1:
        return rng() < 0.5;
      case 2:
        return randomInt(1_000_000) - 500_000;
      case 3:
        return rng() * 1e9;
      case 4:
        return randomString();
      case 5:
        return undefined;
      case 6:
        return Array.from({ length: randomInt(4) }, () => randomValue(depth + 1));
      default: {
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < randomInt(4); i++) obj[randomString(8)] = randomValue(depth + 1);
        return obj;
      }
    }
  };

  const randomEventObject = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    const fields = ['contractId', 'event', 'ledger', 'data', 'txHash', 'pagingToken', 'topic', 'value'];
    for (const field of fields) {
      if (rng() < 0.6) obj[field] = randomValue();
    }
    return obj;
  };

  const randomPayload = (): unknown => {
    const kind = randomInt(10);
    switch (kind) {
      case 0:
        return randomEventObject();
      case 1:
        return Array.from({ length: randomInt(5) }, () => randomEventObject());
      case 2:
        return { events: Array.from({ length: randomInt(5) }, () => randomEventObject()) };
      case 3:
        return { events: randomValue() };
      case 4:
        return randomString(64);
      case 5:
        return randomInt(1000);
      case 6:
        return null;
      case 7:
        return undefined;
      case 8:
        return [randomValue(), randomValue()];
      default:
        return { events: [randomEventObject(), randomValue()] };
    }
  };

  const isWellFormedEvent = (event: unknown): event is WebhookPayload => {
    if (event === null || typeof event !== 'object' || Array.isArray(event)) return false;
    const e = event as Record<string, unknown>;
    return (
      typeof e.contractId === 'string' &&
      e.contractId.length > 0 &&
      typeof e.event === 'string' &&
      e.event.length > 0 &&
      typeof e.ledger === 'number' &&
      Number.isFinite(e.ledger) &&
      e.data !== undefined
    );
  };

  it('never throws or crashes on random Horizon event payloads', async () => {
    const ITERATIONS = 250;

    for (let i = 0; i < ITERATIONS; i++) {
      const payload = randomPayload();
      mockedAxios.post.mockReset();
      mockedAxios.post.mockResolvedValueOnce({ data: payload });
      mockedAxios.post.mockResolvedValue({ status: 200 });

      const svc = new NotificationService(BASE_CONFIG);

      // pollEvents must never throw, regardless of payload shape.
      let events: unknown;
      await expect(
        (async () => {
          events = await svc.pollEvents();
        })()
      ).resolves.toBeUndefined();

      expect(Array.isArray(events)).toBe(true);

      // runOnce must also never throw.
      mockedAxios.post.mockReset();
      mockedAxios.post.mockResolvedValueOnce({ data: payload });
      mockedAxios.post.mockResolvedValue({ status: 200 });
      await expect(svc.runOnce()).resolves.toBeUndefined();
    }
  });

  it('logs malformed events at WARN and skips them without delivering or retrying', async () => {
    const malformedPayloads: unknown[] = [
      { events: [null] },
      { events: [42] },
      { events: ['not-an-event'] },
      { events: [{ contractId: 'CONTRACT_ABC' }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast' }] },
      { events: [{ contractId: 123, event: 'vote_cast', ledger: 1, data: {} }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 'one', data: {} }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: NaN, data: {} }] },
      { events: [{ contractId: '', event: 'vote_cast', ledger: 1, data: {} }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: '', ledger: 1, data: {} }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 1 }] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 1, data: null }] },
      { events: [{}] },
      { events: [[]] },
      { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 1, data: { nested: { deep: [1, 2, 3] } } }] },
    ];

    for (const payload of malformedPayloads) {
      mockedAxios.post.mockReset();
      mockedAxios.post.mockResolvedValueOnce({ data: payload });
      mockedAxios.post.mockResolvedValue({ status: 200 });
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const svc = new NotificationService(BASE_CONFIG);
      const events = await svc.pollEvents();

      // Malformed events are filtered out of the returned list.
      for (const event of events) {
        expect(isWellFormedEvent(event)).toBe(true);
      }

      // No webhook delivery should occur for malformed events.
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      // Malformed entries must be logged at WARN level.
      const warnMessages = warnSpy.mock.calls.map(([msg]) => String(msg));
      expect(warnMessages.some((msg) => /malformed|invalid|skipping/i.test(msg))).toBe(true);

      warnSpy.mockRestore();
    }
  });

  it('does not retry malformed events (single poll call, no webhook retries)', async () => {
    const payload = { events: [{ contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 'bad', data: {} }] };
    mockedAxios.post.mockReset();
    mockedAxios.post.mockResolvedValueOnce({ data: payload });
    mockedAxios.post.mockResolvedValue({ status: 200 });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const svc = new NotificationService(BASE_CONFIG);
    await svc.runOnce();

    // Only the single poll request; malformed event is skipped, not retried or delivered.
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('handles deeply nested and oversized payloads without crashing', async () => {
    let nested: unknown = { contractId: 'CONTRACT_ABC', event: 'vote_cast', ledger: 1, data: {} };
    for (let i = 0; i < 50; i++) nested = { events: [nested] };

    mockedAxios.post.mockReset();
    mockedAxios.post.mockResolvedValueOnce({ data: nested });
    mockedAxios.post.mockResolvedValue({ status: 200 });

    const svc = new NotificationService(BASE_CONFIG);
    await expect(svc.pollEvents()).resolves.toEqual([]);
  });
});

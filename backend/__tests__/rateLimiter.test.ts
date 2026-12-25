import {
  RateLimiter,
  applyRateLimit,
  applySubscriptionRateLimit,
  getClientIp,
  createSubscriptionRateLimiter,
} from '../src/rateLimiter';
import type { IncomingMessage, ServerResponse } from 'http';

function makeFakeReq(ip: string, forwarded?: string): Partial<IncomingMessage> {
  return {
    headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
    socket: { remoteAddress: ip } as NodeJS.Socket,
  };
}

function makeFakeRes(): {
  res: Partial<ServerResponse>;
  statusCode: number | null;
  headers: Record<string, string>;
  body: string;
} {
  const ctx = { statusCode: null as number | null, headers: {} as Record<string, string>, body: '' };
  const res: Partial<ServerResponse> = {
    setHeader(name: string, value: string | number | readonly string[]) {
      ctx.headers[name] = String(value);
      return this as ServerResponse;
    },
    writeHead(code: number) {
      ctx.statusCode = code;
      return this as ServerResponse;
    },
    end(chunk?: unknown) {
      ctx.body = String(chunk ?? '');
      return this as ServerResponse;
    },
  };
  return { res, ...ctx };
}

describe('RateLimiter', () => {
  it('allows requests within the limit', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, max: 3 });
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
  });

  it('blocks the (max + 1)th request and returns retryAfterSecs > 0', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, max: 3 });
    limiter.check('5.5.5.5');
    limiter.check('5.5.5.5');
    limiter.check('5.5.5.5');
    const result = limiter.check('5.5.5.5');
    expect(result.allowed).toBe(false);
    expect(result.retryAfterSecs).toBeGreaterThan(0);
  });

  it('tracks different IPs independently', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, max: 1 });
    expect(limiter.check('10.0.0.1').allowed).toBe(true);
    expect(limiter.check('10.0.0.2').allowed).toBe(true);
    // Second request for first IP should be rejected
    expect(limiter.check('10.0.0.1').allowed).toBe(false);
    // First IP rejection should not affect second IP's first request
    expect(limiter.check('10.0.0.2').allowed).toBe(false);
  });

  it('resets the count after the window expires', () => {
    jest.useFakeTimers();
    const limiter = new RateLimiter({ windowMs: 1_000, max: 1 });
    expect(limiter.check('9.9.9.9').allowed).toBe(true);
    expect(limiter.check('9.9.9.9').allowed).toBe(false);
    jest.advanceTimersByTime(1_001);
    expect(limiter.check('9.9.9.9').allowed).toBe(true);
    jest.useRealTimers();
  });
});

describe('getClientIp', () => {
  it('returns remoteAddress when no X-Forwarded-For header', () => {
    const req = makeFakeReq('1.2.3.4') as IncomingMessage;
    expect(getClientIp(req)).toBe('1.2.3.4');
  });

  it('returns the first IP in X-Forwarded-For', () => {
    const req = makeFakeReq('1.2.3.4', '9.8.7.6, 1.1.1.1') as IncomingMessage;
    expect(getClientIp(req)).toBe('9.8.7.6');
  });
});

describe('applyRateLimit', () => {
  it('returns false and does not send a response when within limit', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, max: 10 });
    const { res, statusCode } = makeFakeRes();
    const req = makeFakeReq('1.1.1.1') as IncomingMessage;
    const handled = applyRateLimit(limiter, req, res as ServerResponse);
    expect(handled).toBe(false);
    expect(statusCode).toBeNull();
  });

  it('returns true, sends 429 with Retry-After header on limit breach', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, max: 1 });
    const req = makeFakeReq('2.2.2.2') as IncomingMessage;
    // Consume the 1 allowed request
    limiter.check('2.2.2.2');
    const fake = makeFakeRes();
    const handled = applyRateLimit(limiter, req, fake.res as ServerResponse);
    expect(handled).toBe(true);
    expect(fake.statusCode).toBe(429);
    expect(fake.headers['Retry-After']).toBeDefined();
    expect(Number(fake.headers['Retry-After'])).toBeGreaterThan(0);
    const body = JSON.parse(fake.body) as { error: string; retryAfter: number };
    expect(body.error).toBe('Too Many Requests');
  });
});

describe('subscription rate limiter', () => {
  const originalEnv = process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    } else {
      process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR = originalEnv;
    }
    jest.useRealTimers();
  });

  it('allows up to 10 requests per IP per hour by default', () => {
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    for (let i = 0; i < 10; i++) {
      expect(limiter.check('3.3.3.3').allowed).toBe(true);
    }
  });

  it('rejects the 11th request with allowed=false and retryAfterSecs > 0', () => {
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    for (let i = 0; i < 10; i++) {
      limiter.check('4.4.4.4');
    }
    const result = limiter.check('4.4.4.4');
    expect(result.allowed).toBe(false);
    expect(result.retryAfterSecs).toBeGreaterThan(0);
  });

  it('tracks different IPs independently', () => {
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    for (let i = 0; i < 10; i++) {
      expect(limiter.check('6.6.6.6').allowed).toBe(true);
    }
    expect(limiter.check('6.6.6.6').allowed).toBe(false);
    expect(limiter.check('7.7.7.7').allowed).toBe(true);
  });

  it('resets the count after the one-hour window', () => {
    jest.useFakeTimers();
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    for (let i = 0; i < 10; i++) {
      limiter.check('8.8.8.8');
    }
    expect(limiter.check('8.8.8.8').allowed).toBe(false);
    jest.advanceTimersByTime(60 * 60 * 1000 + 1);
    expect(limiter.check('8.8.8.8').allowed).toBe(true);
  });

  it('is configurable via SUBSCRIPTION_RATE_LIMIT_PER_HOUR env var', () => {
    process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR = '2';
    const limiter = createSubscriptionRateLimiter();
    expect(limiter.check('11.11.11.11').allowed).toBe(true);
    expect(limiter.check('11.11.11.11').allowed).toBe(true);
    expect(limiter.check('11.11.11.11').allowed).toBe(false);
  });

  it('is configurable via constructor option', () => {
    const limiter = new RateLimiter({ windowMs: 60 * 60 * 1000, max: 3 });
    expect(limiter.check('12.12.12.12').allowed).toBe(true);
    expect(limiter.check('12.12.12.12').allowed).toBe(true);
    expect(limiter.check('12.12.12.12').allowed).toBe(true);
    expect(limiter.check('12.12.12.12').allowed).toBe(false);
  });
});

describe('applySubscriptionRateLimit', () => {
  const originalEnv = process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    } else {
      process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR = originalEnv;
    }
  });

  it('returns false and sends no response when within the limit', () => {
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    const fake = makeFakeRes();
    const req = makeFakeReq('13.13.13.13') as IncomingMessage;
    const handled = applySubscriptionRateLimit(limiter, req, fake.res as ServerResponse);
    expect(handled).toBe(false);
    expect(fake.statusCode).toBeNull();
  });

  it('returns true with status 429 and positive Retry-After when limit exceeded', () => {
    delete process.env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
    const limiter = createSubscriptionRateLimiter();
    const req = makeFakeReq('14.14.14.14') as IncomingMessage;
    for (let i = 0; i < 10; i++) {
      limiter.check('14.14.14.14');
    }
    const fake = makeFakeRes();
    const handled = applySubscriptionRateLimit(limiter, req, fake.res as ServerResponse);
    expect(handled).toBe(true);
    expect(fake.statusCode).toBe(429);
    expect(fake.headers['Retry-After']).toBeDefined();
    expect(Number(fake.headers['Retry-After'])).toBeGreaterThan(0);
    const body = JSON.parse(fake.body) as { error: string; retryAfter: number };
    expect(body.error).toBe('Too Many Requests');
  });
});

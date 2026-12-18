/**
 * Simple in-memory sliding-window rate limiter for Node's http.Server.
 *
 * Configuration (env vars):
 *   RATE_LIMIT_WINDOW_MS  – window length in milliseconds (default: 60 000 = 1 min)
 *   RATE_LIMIT_MAX        – max requests per window per IP (default: 60)
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { createHmac, randomBytes } from 'crypto';
import { sendProblem, PROBLEM_TYPES } from './problemJson';

export interface RateLimiterOptions {
  windowMs?: number;
  max?: number;
}

interface IpEntry {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly windowMs: number;
  private readonly max: number;
  private readonly store = new Map<string, IpEntry>();

  constructor(opts: RateLimiterOptions = {}) {
    this.windowMs = opts.windowMs ?? Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
    this.max = opts.max ?? Number(process.env.RATE_LIMIT_MAX ?? 60);
  }

  /**
   * Check whether the request should be allowed.
   * Returns `true` if the request is within the limit, `false` if it should be
   * rejected with 429.
   */
  check(ip: string): { allowed: boolean; retryAfterSecs: number } {
    const now = Date.now();
    let entry = this.store.get(ip);

    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + this.windowMs };
      this.store.set(ip, entry);
      return { allowed: true, retryAfterSecs: 0 };
    }

    entry.count += 1;

    if (entry.count > this.max) {
      const retryAfterSecs = Math.ceil((entry.resetAt - now) / 1_000);
      return { allowed: false, retryAfterSecs };
    }

    return { allowed: true, retryAfterSecs: 0 };
  }

  /** Periodically clean up expired entries to avoid unbounded memory growth. */
  startCleanup(intervalMs = 5 * 60_000): ReturnType<typeof setInterval> {
    return setInterval(() => {
      const now = Date.now();
      for (const [ip, entry] of this.store) {
        if (now > entry.resetAt) this.store.delete(ip);
      }
    }, intervalMs);
  }
}

/**
 * Faucet-specific rate limiter keyed by a salted HMAC-SHA256 hash of the client
 * IP. Plaintext IPs are never stored.
 *
 * Configuration (env vars):
 *   FAUCET_IP_COOLDOWN_MS  – window length in milliseconds (default: 86 400 000 = 24 h)
 *   FAUCET_IP_MAX          – max claims per window per IP (default: 1)
 *   FAUCET_IP_HASH_SECRET  – HMAC secret; a random one is generated if unset
 */
export interface FaucetIpLimiterOptions {
  windowMs?: number;
  max?: number;
  secret?: string;
}

interface FaucetIpEntry {
  count: number;
  resetAt: number;
}

export class FaucetIpLimiter {
  private readonly windowMs: number;
  private readonly max: number;
  private readonly secret: string;
  private readonly store = new Map<string, FaucetIpEntry>();

  constructor(opts: FaucetIpLimiterOptions = {}) {
    this.windowMs = opts.windowMs ?? Number(process.env.FAUCET_IP_COOLDOWN_MS ?? 86_400_000);
    this.max = opts.max ?? Number(process.env.FAUCET_IP_MAX ?? 1);
    this.secret = opts.secret ?? process.env.FAUCET_IP_HASH_SECRET ?? randomBytes(32).toString('hex');
  }

  /** Hash an IP with a salted HMAC-SHA256 so plaintext is never stored. */
  hashIp(ip: string): string {
    return createHmac('sha256', this.secret).update(ip).digest('hex');
  }

  /**
   * Check whether a claim from `ip` is allowed.
   * Returns `{ allowed, retryAfterSecs }`; `allowed` is `false` when the IP
   * has exceeded the per-window claim limit.
   */
  check(ip: string, now: number = Date.now()): { allowed: boolean; retryAfterSecs: number } {
    const key = this.hashIp(ip);
    let entry = this.store.get(key);

    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + this.windowMs };
      this.store.set(key, entry);
      return { allowed: true, retryAfterSecs: 0 };
    }

    if (entry.count >= this.max) {
      const retryAfterSecs = Math.ceil((entry.resetAt - now) / 1_000);
      return { allowed: false, retryAfterSecs };
    }

    entry.count += 1;
    return { allowed: true, retryAfterSecs: 0 };
  }

  /** Periodically clean up expired entries to avoid unbounded memory growth. */
  startCleanup(intervalMs = 5 * 60_000): ReturnType<typeof setInterval> {
    return setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.store) {
        if (now > entry.resetAt) this.store.delete(key);
      }
    }, intervalMs);
  }
}

/** Extract the real client IP from the request, respecting X-Forwarded-For. */
export function getClientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded.split(',')[0];
    return first.trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Apply rate limiting to a response.
 * Returns `true` if the response was handled (429 sent) so the caller can return early.
 */
export function applyRateLimit(
  limiter: RateLimiter,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const ip = getClientIp(req);
  const { allowed, retryAfterSecs } = limiter.check(ip);

  if (!allowed) {
    res.setHeader('Retry-After', String(retryAfterSecs));
    sendProblem(res, req, {
      type: PROBLEM_TYPES.tooManyRequests,
      title: 'Too Many Requests',
      status: 429,
      detail: `Retry after ${retryAfterSecs} seconds.`,
    });
    return true;
  }

  return false;
}

/**
 * Create a dedicated rate limiter for the `/csp-report` ingestion endpoint.
 * CSP reports are fire-and-forget from browsers, so the limit is intentionally
 * stricter than the global limiter to prevent report flooding / DoS.
 *
 * Configuration (env vars):
 *   CSP_REPORT_RATE_LIMIT_WINDOW_MS – window length in ms (default: 60 000 = 1 min)
 *   CSP_REPORT_RATE_LIMIT_MAX       – max reports per window per IP (default: 20)
 */
export function createCspReportRateLimiter(opts: RateLimiterOptions = {}): RateLimiter {
  return new RateLimiter({
    windowMs: opts.windowMs ?? Number(process.env.CSP_REPORT_RATE_LIMIT_WINDOW_MS ?? 60_000),
    max: opts.max ?? Number(process.env.CSP_REPORT_RATE_LIMIT_MAX ?? 20),
  });
}

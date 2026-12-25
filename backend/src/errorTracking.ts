/**
 * Error tracking integration using Sentry.
 *
 * Alert trigger conditions:
 *   - Unhandled promise rejections   → captured automatically via init()
 *   - Unhandled exceptions           → captured automatically via init()
 *   - Webhook delivery failures      → call captureError() with context
 *   - Event polling failures ≥ 3     → call captureError() with retry count
 *   - Any manually caught error      → call captureError() with breadcrumbs
 *
 * Set SENTRY_DSN in the environment to enable. If unset, errors are only
 * logged locally (safe for local development).
 *
 * NOTE: SENTRY_DSN is intentionally excluded from pino log output via the
 * redact config in logger.ts so it is never accidentally written to logs.
 *
 * ---------------------------------------------------------------------------
 * PII / secret scrubbing rules
 * ---------------------------------------------------------------------------
 * Every event sent to Sentry passes through `beforeSend`, which recursively
 * redacts values whose key matches a sensitive pattern (case-insensitive):
 *
 *   - Request headers: `authorization`, `cookie`, `set-cookie`, `x-api-key`,
 *     `proxy-authorization`, `x-auth-token`
 *   - Any key containing: `token`, `secret`, `password`, `passwd`,
 *     `privatekey`, `private_key`, `apikey`, `api_key`, `credential`,
 *     `session`, `dsn`
 *   - Environment values: `SENTRY_DSN`, `FAUCET_SECRET_KEY_FILE` (and the
 *     contents of the file it points to, if ever attached as context)
 *
 * Redacted values are replaced with the literal string `[REDACTED]`.
 * Scrubbing is applied to `event.request.headers`, `event.extra`,
 * `event.contexts`, `event.tags`, and every breadcrumb's `data`.
 *
 * Do NOT attach raw request bodies, auth headers, or secret env values to
 * Sentry context — they will be scrubbed, but avoid collecting them at all.
 * ---------------------------------------------------------------------------
 */

import * as Sentry from '@sentry/node';
import { logger } from './logger';

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|set-cookie|x-api-key|proxy-authorization|x-auth-token|token|secret|password|passwd|private_?key|api_?key|credential|session|dsn)/i;

const SENSITIVE_ENV_KEYS = ['SENTRY_DSN', 'FAUCET_SECRET_KEY_FILE'];

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? REDACTED : scrubValue(v, depth + 1);
  }
  return out;
}

function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  if (event.request?.headers) {
    event.request.headers = scrubValue(event.request.headers) as Record<string, string>;
  }
  if (event.extra) {
    event.extra = scrubValue(event.extra) as Record<string, unknown>;
  }
  if (event.contexts) {
    event.contexts = scrubValue(event.contexts) as Record<string, unknown>;
  }
  if (event.tags) {
    event.tags = scrubValue(event.tags) as Record<string, unknown>;
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((b) => ({
      ...b,
      data: b.data ? (scrubValue(b.data) as Record<string, unknown>) : b.data,
    }));
  }
  return event;
}

function resolveEnvironment(): string {
  const env = process.env.NODE_ENV ?? 'development';
  if (env === 'staging' || env === 'production') return env;
  return env;
}

export function initErrorTracking(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) {
    logger.warn({ event: 'sentry_disabled' }, 'SENTRY_DSN not set — Sentry disabled, logging to stderr only');
    return;
  }

  Sentry.init({
    dsn,
    environment: resolveEnvironment(),
    release: process.env.APP_VERSION,
    tracesSampleRate: 0.1,
    initialScope: {
      tags: {
        node_version: process.version,
      },
      extra: {
        nodeVersion: process.version,
      },
    },
    beforeSend(event) {
      return scrubEvent(event);
    },
  });

  logger.info(
    { event: 'sentry_initialized', environment: resolveEnvironment(), nodeVersion: process.version },
    'Sentry initialised',
  );
}

/**
 * Attach request context (request ID and route) to the current Sentry scope.
 * Call from middleware so errors caught downstream carry triage context.
 */
export function setRequestContext(requestId?: string, route?: string): void {
  Sentry.configureScope((scope) => {
    if (requestId) scope.setTag('request_id', requestId);
    if (route) scope.setTag('route', route);
  });
}

export function captureError(error: unknown, context?: Record<string, unknown>): void {
  const err = error instanceof Error ? error : new Error(String(error));

  const requestId = typeof context?.requestId === 'string' ? context.requestId : undefined;
  const route = typeof context?.route === 'string' ? context.route : undefined;

  if (context || requestId || route) {
    Sentry.withScope((scope) => {
      if (requestId) scope.setTag('request_id', requestId);
      if (route) scope.setTag('route', route);
      if (context) scope.setExtras(scrubValue(context) as Record<string, unknown>);
      Sentry.captureException(err);
    });
  } else {
    Sentry.captureException(err);
  }

  // Always log locally so operators see it even without Sentry configured.
  logger.error({ err, ...context }, err.message);
}

export async function flushErrorTracking(timeoutMs = 2000): Promise<void> {
  await Sentry.close(timeoutMs);
}

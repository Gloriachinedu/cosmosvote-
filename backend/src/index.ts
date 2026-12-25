import { randomUUID } from 'crypto';
import { loadEnv } from './env';
import {
  initErrorTracking,
  flushErrorTracking,
  captureError,
  setErrorTrackingRequestContext,
} from './errorTracking';
import { createHealthServer } from './health';
import { NotificationService } from './notificationService';
import { logger } from './logger';
import { timingSafeCompare } from './secrets';
import { requestContext } from './requestContext';
import { auditLogger } from './auditLogger';
import { RateLimiter, applyRateLimit } from './rateLimit';
import { persistCspReport, getCspReportSummary } from './cspReports';
import helmet from 'helmet';
import compression from 'compression';
import type { IncomingMessage, ServerResponse } from 'http';

// Validate env vars before anything else — fails fast with a clear message.
const env = loadEnv();

// Must be called before any async work so unhandled rejections are captured.
initErrorTracking();

// Warn at boot if TLS certificate validation has been globally disabled.
checkTlsEnforcement();

// Initialize the append-only audit log for admin operations.
auditLogger.init({ logPath: env.AUDIT_LOG_PATH });

// Apply pending SQLite schema migrations (proposal comments, faucet claims, ...).
runMigrations(env.DATABASE_PATH);

const service = new NotificationService({
  rpcUrl: env.STELLAR_RPC_URL,
  contractId: env.GOVERNANCE_CONTRACT_ID,
  webhookUrl: env.WEBHOOK_URL,
  pollIntervalMs: env.POLL_INTERVAL_MS,
});

// Security headers middleware. Applied to every HTTP response.
// HTTPS-only enforcement: HSTS (max-age=31536000) instructs browsers to
// only use HTTPS for this host for one year. The API must be served over
// TLS (terminated at the load balancer / reverse proxy) for HSTS to take
// effect; plain-HTTP deployments should redirect to HTTPS upstream.
const securityHeaders = helmet({
  hsts: { maxAge: 31536000, includeSubDomains: true },
  frameguard: { action: 'deny' },
  noSniff: true,
  referrerPolicy: { policy: 'strict-origin' },
});

// Response compression middleware. Negotiates gzip/brotli via the client's
// Accept-Encoding header, only compresses bodies larger than 1 KB, and skips
// already-compressed binary content types (images, zip, etc.).
const compressionMiddleware = compression({
  threshold: 1024,
  filter: (req, res) => {
    const contentType = res.getHeader('Content-Type');
    if (typeof contentType === 'string') {
      const type = contentType.toLowerCase();
      const alreadyCompressed = [
        'image/',
        'video/',
        'audio/',
        'application/zip',
        'application/gzip',
        'application/x-gzip',
        'application/x-compress',
        'application/x-rar-compressed',
        'application/x-7z-compressed',
        'application/octet-stream',
      ];
      if (alreadyCompressed.some((prefix) => type.startsWith(prefix))) {
        return false;
      }
    }
    // Fall back to the default filter (respects Accept-Encoding, skips HEAD, etc.).
    return compression.filter(req, res);
  },
});

// Off-chain proposal discussion comments (POST/GET /proposals/:id/comments).
const proposalCommentsRouter = createProposalCommentsRouter({
  dbPath: env.DATABASE_PATH,
});

// Faucet claim history per wallet (GET /faucet/history/:address).
const faucetHistoryRouter = createFaucetHistoryRouter({
  dbPath: env.DATABASE_PATH,
});

const healthServer = createHealthServer(
  () => service.checkReadiness(),
  securityHeaders,
  compressionMiddleware,
  [proposalCommentsRouter, faucetHistoryRouter],
);

// ---------------------------------------------------------------------------
// CSP violation reporting (issue #524)
// ---------------------------------------------------------------------------

const CSP_REPORT_MAX_BYTES = 64 * 1024;
const CSP_REPORT_MAX_FIELD_LENGTH = 2048;

// Rate limit CSP report ingestion to prevent DoS via report flooding.
const cspReportRateLimiter = new RateLimiter({
  windowMs: 60_000,
  max: 120,
  keyPrefix: 'csp-report',
});

function sanitizeCspField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Strip control characters and clamp length to keep stored/logged data safe.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, CSP_REPORT_MAX_FIELD_LENGTH);
}

function normalizeCspReport(raw: Record<string, unknown>): Record<string, string | undefined> {
  const body = (raw['csp-report'] ?? raw) as Record<string, unknown>;
  return {
    documentUri: sanitizeCspField(body['document-uri'] ?? body.documentURL),
    referrer: sanitizeCspField(body.referrer),
    violatedDirective: sanitizeCspField(
      body['violated-directive'] ?? body.effectiveDirective,
    ),
    effectiveDirective: sanitizeCspField(body.effectiveDirective),
    originalPolicy: sanitizeCspField(body['original-policy']),
    blockedUri: sanitizeCspField(body['blocked-uri'] ?? body.blockedURL),
    sourceFile: sanitizeCspField(body['source-file'] ?? body.sourceFile),
    lineNumber: sanitizeCspField(String(body['line-number'] ?? body.lineNumber ?? '')),
    columnNumber: sanitizeCspField(String(body['column-number'] ?? body.columnNumber ?? '')),
    scriptSample: sanitizeCspField(body['script-sample'] ?? body.sample),
    disposition: sanitizeCspField(body.disposition),
  };
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleCspReport(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const limited = applyRateLimit(req, res, cspReportRateLimiter);
  if (limited) return;

  let rawBody: string;
  try {
    rawBody = await readBody(req, CSP_REPORT_MAX_BYTES);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'invalid_body';
    if (message === 'payload_too_large') {
      sendJson(res, 413, { error: 'payload_too_large' });
    } else {
      sendJson(res, 400, { error: 'invalid_body' });
    }
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, { error: 'invalid_json' });
    return;
  }

  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  const entries: Record<string, unknown>[] = [];

  if (contentType.includes('application/reports+json')) {
    // Reporting API format: array of { type: 'csp-violation', body: {...} }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of list) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        if (record.type === 'csp-violation' || record.body) {
          entries.push((record.body as Record<string, unknown>) ?? record);
        }
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    // Legacy application/csp-report format: { "csp-report": {...} }
    entries.push(parsed as Record<string, unknown>);
  }

  if (entries.length === 0) {
    sendJson(res, 400, { error: 'no_reports' });
    return;
  }

  for (const entry of entries.slice(0, 20)) {
    const report = normalizeCspReport(entry);
    logger.warn(
      { event: 'csp_violation', ...report },
      'CSP violation reported',
    );
    auditLogger.log({
      action: 'csp_report',
      actor: 'browser',
      details: report,
    });
    try {
      await persistCspReport(report);
    } catch (err) {
      logger.error(
        { event: 'csp_report_persist_failed', err },
        'failed to persist CSP violation report',
      );
    }
  }

  // CSP reporting endpoints conventionally respond 204 No Content.
  res.writeHead(204);
  res.end();
}

async function handleCspSummary(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const limited = applyRateLimit(req, res, cspReportRateLimiter);
  if (limited) return;

  try {
    const summary = await getCspReportSummary();
    sendJson(res, 200, summary);
  } catch (err) {
    logger.error(
      { event: 'csp_summary_failed', err },
      'failed to build CSP report summary',
    );
    sendJson(res, 500, { error: 'summary_unavailable' });
  }
}

// Attach CSP reporting routes to the health/HTTP server.
const baseRequestListener = healthServer.listeners('request')[0] as
  | ((req: IncomingMessage, res: ServerResponse) => void)
  | undefined;

healthServer.removeAllListeners('request');
healthServer.on('request', (req: IncomingMessage, res: ServerResponse) => {
  const path = (req.url ?? '').split('?')[0];

  if (path === '/csp-report' && req.method === 'POST') {
    void handleCspReport(req, res).catch((err) => {
      logger.error({ event: 'csp_report_error', err }, 'unhandled CSP report error');
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    });
    return;
  }

  if (path === '/admin/csp-reports/summary' && req.method === 'GET') {
    void handleCspSummary(req, res).catch((err) => {
      logger.error({ event: 'csp_summary_error', err }, 'unhandled CSP summary error');
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    });
    return;
  }

  if (baseRequestListener) {
    baseRequestListener(req, res);
  } else {
    sendJson(res, 404, { error: 'not_found' });
  }
});

const healthPort = env.HEALTH_PORT;
healthServer.listen(healthPort, '0.0.0.0', () => {
  console.info(
    `[cosmosvote-backend] health endpoints listening on port ${healthPort} (version ${APP_VERSION})`,
  );
});

// Timing-safe comparison for any admin token / webhook secret checks performed
// at the entrypoint. Never use `===` for secret comparisons.
export function isAuthorizedToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  return timingSafeCompare(provided, expected);
}

service.start();
// Log only non-sensitive metadata — never spread `env` or Keypair objects here.
logger.info({ event: 'startup' }, 'notification service started');

// Maximum time to wait for in-flight HTTP requests to finish before forcing
// the process to exit. Prevents a stuck connection from blocking shutdown
// indefinitely (e.g. during a rolling deploy or container restart).
const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 10000);

function closeServerWithTimeout(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      logger.warn(
        { event: 'shutdown_timeout', timeoutMs },
        'forcing shutdown: in-flight requests did not complete in time'
      );
      resolve();
    }, timeoutMs);

    healthServer.close(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
  });
}

async function shutdown() {
  logger.info({ event: 'shutdown' }, 'notification service stopping');
  service.stop();
  await closeServerWithTimeout(SHUTDOWN_TIMEOUT_MS);
  await flushErrorTracking();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
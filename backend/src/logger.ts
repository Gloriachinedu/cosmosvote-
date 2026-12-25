/**
 * Structured JSON logger using pino.
 *
 * Features:
 *   - JSON output suitable for production log aggregators (Datadog, Loki, etc.)
 *   - Log level controlled by LOG_LEVEL env var (default: "info")
 *   - Every entry includes timestamp, service name, and optional traceId
 *   - Sensitive fields (webhookUrl, email, secret keys, mnemonics, private
 *     keys) are redacted
 *
 * Redaction:
 *   All paths listed in REDACTED_FIELDS are replaced with "[Redacted]" by
 *   pino's redact option. This covers top-level and one-level-nested
 *   variants of secret material, including:
 *     - secretKey / *.secretKey
 *     - mnemonic / *.mnemonic
 *     - privateKey / *.privateKey
 *     - FAUCET_SECRET_KEY / *.FAUCET_SECRET_KEY
 *     - STELLAR_SECRET_KEY, FAUCET_ADMIN_SECRET_KEY, adminSecretKey,
 *       secretKeyFile, faucetSecretKey, password, token, apiKey,
 *       authorization, dsn, webhookUrl, email, emailAddress
 *   Never log a Keypair object or spread env vars containing secrets into a
 *   log call; rely on these redaction paths as a safety net.
 *
 * Usage:
 *   import { logger } from './logger';
 *   logger.info({ traceId: '...', event: 'proposal_created' }, 'New proposal');
 *   logger.error({ err }, 'Poll failed');
 *   logger.child({ traceId }).info('...');
 */

import pino from 'pino';
import { getRequestId } from './requestContext';

/**
 * Fields that must never appear in plain text in log output.
 * pino redactFields replaces the values with "[Redacted]".
 */
export const REDACTED_FIELDS = [
  'webhookUrl',
  'email',
  'emailAddress',
  'secretKey',
  'mnemonic',
  'privateKey',
  'STELLAR_SECRET_KEY',
  'FAUCET_ADMIN_SECRET_KEY',
  'FAUCET_SECRET_KEY',
  'adminSecretKey',
  'secretKeyFile',
  'faucetSecretKey',
  '*.secretKey',
  '*.mnemonic',
  '*.privateKey',
  '*.adminSecretKey',
  '*.FAUCET_ADMIN_SECRET_KEY',
  '*.FAUCET_SECRET_KEY',
  'password',
  'token',
  'apiKey',
  'authorization',
  'dsn',
];

const LOG_LEVEL = process.env.LOG_LEVEL ?? 'info';

export const logger = pino({
  level: LOG_LEVEL,
  base: {
    service: 'cosmosvote-backend',
    pid: process.pid,
  },
  /**
   * Merge the current request ID (from AsyncLocalStorage) into every log
   * object. No-op when there is no active request context.
   */
  mixin() {
    const requestId = getRequestId();
    return requestId ? { requestId } : {};
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: REDACTED_FIELDS,
    censor: '[Redacted]',
  },
  // Produce valid JSON even when piped through pretty-printers in dev
  formatters: {
    level(label) {
      return { level: label };
    },
  },
});

/**
 * Create a child logger pre-bound with a traceId.
 * Use this at the start of each request or async operation.
 *
 * @example
 *   const log = childLogger(traceId);
 *   log.info('Starting poll cycle');
 */
export function childLogger(traceId: string): pino.Logger {
  return logger.child({ traceId });
}

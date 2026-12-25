/**
 * Notification service — polls Horizon/Soroban RPC for contract events
 * and delivers them to configured webhooks.
 *
 * Outgoing webhook payloads are signed with HMAC-SHA256 when a shared
 * secret is configured (via `WEBHOOK_SECRET`). The signature is sent in
 * the `X-CosmosVote-Signature` header as `sha256=<hex>`.
 *
 * Verification example (Node.js):
 *
 *   import crypto from 'crypto';
 *
 *   const expected = 'sha256=' + crypto
 *     .createHmac('sha256', process.env.WEBHOOK_SECRET!)
 *     .update(rawRequestBody) // the exact bytes received, before JSON.parse
 *     .digest('hex');
 *
 *   const received = req.headers['x-cosmosvote-signature'];
 *   const valid = received === expected; // use timingSafeEqual in production
 */

import axios from 'axios';
import Database from 'better-sqlite3';
import { captureError } from './errorTracking';
import { logger } from './logger';
import { validateWebhookUrl } from './webhookUrlValidator';
import {
  notificationSentTotal,
  notificationFailedTotal,
  webhookLatencySeconds,
  activeSubscriptions,
} from './metrics';

const MAX_POLL_FAILURES = 3;
const MAX_WEBHOOK_RETRIES = 3;
const INITIAL_WEBHOOK_RETRY_DELAY_MS = 1_000;

const DEFAULT_DB_PATH = process.env.DB_PATH ?? 'data/notifications.db';

export interface DeadLetterEntry {
  id: number;
  payload: string;
  error: string;
  attempts: number;
  created_at: string;
}

function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const status = (error as { response?: { status?: unknown } }).response?.status;
  return typeof status === 'number' ? status : undefined;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function computeSignature(rawBody: string, secret: string): string {
  const hex = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `${SIGNATURE_PREFIX}${hex}`;
}

export interface WebhookPayload {
  contractId: string;
  event: string;
  ledger: number;
  data: unknown;
}

/** Raw Horizon event record as received from the RPC node (untrusted). */
export interface HorizonEventRecord {
  id: string;
  ledger: number;
  contract_id: string;
  topic: string[];
  value: unknown;
  created_at: string;
}

export type ParseEventResult =
  | { ok: true; payload: WebhookPayload }
  | { ok: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate and normalize a single untrusted Horizon event record.
 * Never throws: malformed input yields `{ ok: false, reason }`.
 */
export function parseEvent(raw: unknown): ParseEventResult {
  try {
    if (!isPlainObject(raw)) {
      return { ok: false, reason: 'event is not an object' };
    }
    const { id, ledger, contract_id: contractId, topic, value, created_at: createdAt } = raw;

    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, reason: 'missing or invalid "id"' };
    }
    if (typeof ledger !== 'number' || !Number.isFinite(ledger) || ledger < 0) {
      return { ok: false, reason: 'missing or invalid "ledger"' };
    }
    if (typeof contractId !== 'string' || contractId.length === 0) {
      return { ok: false, reason: 'missing or invalid "contract_id"' };
    }
    if (!Array.isArray(topic) || topic.some((t) => typeof t !== 'string')) {
      return { ok: false, reason: 'missing or invalid "topic"' };
    }
    if (value === undefined) {
      return { ok: false, reason: 'missing "value"' };
    }
    if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
      return { ok: false, reason: 'missing or invalid "created_at"' };
    }

    return {
      ok: true,
      payload: {
        contractId,
        event: topic[0] ?? '',
        ledger,
        data: value,
      },
    };
  } catch (err) {
    return { ok: false, reason: `unexpected parse error: ${getErrorMessage(err)}` };
  }
}

/**
 * Parse a batch of untrusted Horizon event records.
 * Malformed records are logged at WARN and skipped (never retried).
 */
export function parseEvents(rawEvents: unknown): WebhookPayload[] {
  if (!Array.isArray(rawEvents)) {
    logger.warn(
      { event: 'malformed_event_batch', context: 'event-parsing' },
      'event batch is not an array — skipping'
    );
    return [];
  }

  const payloads: WebhookPayload[] = [];
  for (const raw of rawEvents) {
    const result = parseEvent(raw);
    if (!result.ok) {
      logger.warn(
        { event: 'malformed_event', context: 'event-parsing', reason: result.reason },
        'malformed Horizon event skipped'
      );
      continue;
    }
    payloads.push(result.payload);
  }
  return payloads;
}

export interface NotificationServiceConfig {
  rpcUrl: string;
  contractId: string;
  webhookUrl: string;
  pollIntervalMs?: number;
  dbPath?: string;
}

export class NotificationService {
  private consecutiveFailures = 0;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly db: Database.Database;

  constructor(private readonly config: NotificationServiceConfig) {
    activeSubscriptions.inc();
    this.db = new Database(this.config.dbPath ?? DEFAULT_DB_PATH);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payload TEXT NOT NULL,
        error TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    const validation = validateWebhookUrl(this.config.webhookUrl);
    if (!validation.ok) {
      logger.error(
        {
          event: 'webhook_url_blocked',
          context: 'webhook-registration',
          webhookUrl: this.config.webhookUrl,
          reason: validation.reason,
        },
        'webhook URL rejected by SSRF guard'
      );
      throw new Error(`Blocked webhook URL: ${validation.reason}`);
    }
  }

  async checkReadiness(): Promise<boolean> {
    try {
      const response = await axios.post<{ result?: { status?: string } }>(
        `${this.config.rpcUrl.replace(/\/+$/, '')}/`,
        { jsonrpc: '2.0', id: 1, method: 'getHealth' },
        { timeout: 5_000 }
      );
      return response.data.result?.status === 'healthy';
    } catch {
      return false;
    }
  }

  async pollEvents(): Promise<WebhookPayload[]> {
    try {
      const response = await axios.post<{ events?: unknown }>(
        `${this.config.rpcUrl}/getEvents`,
        { contractIds: [this.config.contractId] },
        { timeout: 10_000 }
      );
      this.consecutiveFailures = 0;
      return this.parseEvents(response.data?.events);
    } catch (err) {
      this.consecutiveFailures += 1;
      const alertThresholdReached = this.consecutiveFailures >= MAX_POLL_FAILURES;
      captureError(err, {
        context: 'event-polling',
        contractId: this.config.contractId,
        consecutiveFailures: this.consecutiveFailures,
        alertThresholdReached,
      });
      if (alertThresholdReached) {
        logger.error(
          {
            event: 'poll_failure_threshold',
            consecutiveFailures: this.consecutiveFailures,
            contractId: this.config.contractId,
          },
          `${this.consecutiveFailures} consecutive poll failures — alert sent`
        );
      } else {
        logger.warn(
          {
            event: 'poll_failure',
            consecutiveFailures: this.consecutiveFailures,
            contractId: this.config.contractId,
            err,
          },
          'event poll failed'
        );
      }
      return [];
    }
  }

  async deliverWebhook(payload: WebhookPayload): Promise<void> {
    // Serialize once so the signature is computed over the exact bytes sent.
    const rawBody = JSON.stringify(payload);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.webhookSecret) {
      headers[SIGNATURE_HEADER] = computeSignature(rawBody, this.webhookSecret);
    }

    for (let attempt = 0; attempt <= MAX_WEBHOOK_RETRIES; attempt += 1) {
      const validation = validateWebhookUrl(this.config.webhookUrl);
      if (!validation.ok) {
        logger.error(
          {
            event: 'webhook_url_blocked',
            context: 'webhook-delivery',
            webhookUrl: this.config.webhookUrl,
            eventType: payload.event,
            reason: validation.reason,
          },
          'webhook delivery skipped: URL rejected by SSRF guard'
        );
        notificationFailedTotal.inc({ contract_id: this.config.contractId });
        return;
      }

      const end = webhookLatencySeconds.startTimer({ contract_id: this.config.contractId });
      try {
        const response = await axios.post(this.config.webhookUrl, rawBody, {
          timeout: 5_000,
          maxRedirects: 0,
          headers,
        });
        end({ status_code: String(response.status) });
        notificationSentTotal.inc({ contract_id: this.config.contractId });
        return;
      } catch (err) {
        const statusCode = getHttpStatus(err);
        end({ status_code: statusCode !== undefined ? String(statusCode) : 'error' });
        const status = statusCode === undefined ? 'unknown status' : `HTTP ${statusCode}`;
        const attemptNumber = attempt + 1;
        const message = getErrorMessage(err);

        if (attempt === MAX_WEBHOOK_RETRIES) {
          notificationFailedTotal.inc({ contract_id: this.config.contractId });
          console.error(
            `[notification] Webhook delivery permanently failed after ${attemptNumber} attempts (${status}): ${message}`
          );
          captureError(err, {
            context: 'webhook-delivery',
            webhookUrl: this.config.webhookUrl,
            event: payload.event,
            attempts: attemptNumber,
            statusCode,
          });
          this.recordDeadLetter(payload, `${status}: ${message}`, attemptNumber);
          return;
        }

        console.error(
          `[notification] Webhook delivery attempt ${attemptNumber}/${MAX_WEBHOOK_RETRIES + 1} failed (${status}): ${message}`
        );
        await new Promise((resolve) =>
          setTimeout(resolve, INITIAL_WEBHOOK_RETRY_DELAY_MS * 2 ** attempt)
        );
      }
    }
  }

  private recordDeadLetter(payload: WebhookPayload, error: string, attempts: number): void {
    try {
      this.db
        .prepare('INSERT INTO dead_letter (payload, error, attempts) VALUES (?, ?, ?)')
        .run(JSON.stringify(payload), error, attempts);
      logger.warn(
        {
          event: 'webhook_dead_letter',
          contractId: this.config.contractId,
          eventType: payload.event,
          attempts,
        },
        'webhook delivery stored in dead letter queue'
      );
    } catch (dbErr) {
      captureError(dbErr, {
        context: 'dead-letter-insert',
        contractId: this.config.contractId,
        event: payload.event,
      });
      logger.error(
        { event: 'dead_letter_insert_failed', err: dbErr },
        'failed to store webhook in dead letter queue'
      );
    }
  }

  listDeadLetters(limit = 100): DeadLetterEntry[] {
    return this.db
      .prepare('SELECT id, payload, error, attempts, created_at FROM dead_letter ORDER BY id DESC LIMIT ?')
      .all(limit) as DeadLetterEntry[];
  }

  /** Parse untrusted Horizon event records, logging and skipping malformed ones. */
  parseEvents(rawEvents: unknown): WebhookPayload[] {
    return parseEvents(rawEvents);
  }

  /** Parse a single untrusted Horizon event record. */
  parseEvent(raw: unknown): ParseEventResult {
    return parseEvent(raw);
  }

  async runOnce(): Promise<void> {
    const events = await this.pollEvents();
    logger.debug({ event: 'poll_cycle', eventCount: events.length }, 'poll cycle complete');
    for (const event of events) {
      await this.deliverWebhook(event);
    }
  }

  start(): void {
    this.running = true;
    logger.info({ event: 'service_start' }, 'notification service loop started');
    const tick = async () => {
      if (!this.running) return;
      await this.runOnce();
      this.timer = setTimeout(tick, this.config.pollIntervalMs ?? 6_000);
    };
    void tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    activeSubscriptions.dec();
    logger.info({ event: 'service_stop' }, 'notification service loop stopped');
  }

  close(): void {
    this.db.close();
  }
}

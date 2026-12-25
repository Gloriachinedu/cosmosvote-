/**
 * Persistent subscription store backed by SQLite (via better-sqlite3).
 *
 * Subscriptions survive process restarts. The schema migration runs
 * automatically on startup — no manual step required.
 *
 * Configuration:
 *   DATABASE_URL  – path to the SQLite file (default: "./data/subscriptions.db")
 *                   Pass ":memory:" for an in-memory database (useful for tests).
 *
 * Usage:
 *   const store = new SubscriptionStore();
 *   store.add({ email: 'alice@example.com', webhookUrl: 'https://…' });
 *   store.findAll();     // SubscriptionRecord[]
 *   store.remove(id);
 *   store.close();       // call on process exit
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Database from 'better-sqlite3';
import { RateLimiter, applyRateLimit } from './rateLimiter';

export interface NewSubscription {
  email: string;
  webhookUrl: string;
  contractId?: string;
}

export interface SubscriptionRecord extends NewSubscription {
  id: number;
  createdAt: number; // Unix timestamp (ms)
}

/**
 * Thrown when attempting to register a subscription whose
 * (email, webhookUrl) pair already exists. Callers should map this
 * to HTTP 409 Conflict.
 */
export class DuplicateSubscriptionError extends Error {
  readonly email: string;
  readonly webhookUrl: string;

  constructor(email: string, webhookUrl: string) {
    super(`Subscription already exists for ${email} with webhook ${webhookUrl}`);
    this.name = 'DuplicateSubscriptionError';
    this.email = email;
    this.webhookUrl = webhookUrl;
  }
}

const DEFAULT_DB_PATH = './data/subscriptions.db';

const DEFAULT_SUBSCRIPTION_RATE_LIMIT_PER_HOUR = 10;
const SUBSCRIPTION_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Parse the per-hour subscription creation limit from the environment.
 * Falls back to 10 when unset or invalid.
 */
export function getSubscriptionRateLimitPerHour(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_SUBSCRIPTION_RATE_LIMIT_PER_HOUR;
  }
  return Math.floor(parsed);
}

/**
 * Shared rate limiter for subscription creation: max N per IP per hour
 * (N configurable via SUBSCRIPTION_RATE_LIMIT_PER_HOUR, default 10).
 */
export const subscriptionRateLimiter = new RateLimiter({
  windowMs: SUBSCRIPTION_RATE_LIMIT_WINDOW_MS,
  max: getSubscriptionRateLimitPerHour(),
});

/**
 * Enforce the subscription creation rate limit for an incoming request.
 * Returns true when the request was rejected (429 + Retry-After already sent),
 * false when the request may proceed.
 */
export function enforceSubscriptionRateLimit(
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  return applyRateLimit(req, res, subscriptionRateLimiter);
}

/**
 * Error thrown when a subscription references a contract ID that is not in
 * the configured allowlist. Carries `status = 400` so the HTTP layer can map
 * it directly to a Bad Request response.
 */
export class UnknownContractError extends Error {
  readonly status = 400;
  readonly contractId: string;

  constructor(contractId: string) {
    super(`Unknown contract ID: ${contractId}`);
    this.name = 'UnknownContractError';
    this.contractId = contractId;
  }
}

/**
 * Build the set of allowed contract IDs from the environment.
 *
 * Sources (all optional, merged):
 *   GOVERNANCE_CONTRACT_ID  – single governance contract ID
 *   TOKEN_CONTRACT_ID       – single token contract ID
 *   ALLOWED_CONTRACT_IDS    – comma-separated list of additional contract IDs
 *
 * An empty allowlist means no contract IDs are permitted.
 */
export function getAllowedContractIds(
  env: NodeJS.ProcessEnv = process.env
): Set<string> {
  const ids = new Set<string>();

  const add = (value: string | undefined): void => {
    if (!value) return;
    for (const part of value.split(',')) {
      const trimmed = part.trim();
      if (trimmed) ids.add(trimmed);
    }
  };

  add(env.GOVERNANCE_CONTRACT_ID);
  add(env.TOKEN_CONTRACT_ID);
  add(env.ALLOWED_CONTRACT_IDS);

  return ids;
}

/**
 * Validate a contract ID against the allowlist.
 * Throws `UnknownContractError` (status 400) if it is not allowed.
 */
export function validateContractId(
  contractId: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  const allowed = getAllowedContractIds(env);
  if (!allowed.has(contractId)) {
    throw new UnknownContractError(contractId);
  }
}

export class SubscriptionStore {
  private readonly db: Database.Database;

  constructor(dbPath = process.env.DATABASE_URL ?? DEFAULT_DB_PATH) {
    // Create parent directories automatically (skip for :memory:)
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new Database(dbPath);
    // Enable WAL for better concurrency
    this.db.pragma('journal_mode = WAL');
    this._migrate();
  }

  // ---------------------------------------------------------------------------
  // Automatic schema migration
  // ---------------------------------------------------------------------------

  private _migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        email       TEXT    NOT NULL,
        webhook_url TEXT    NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_email
        ON subscriptions (email);
    `);

    // Clean up any pre-existing duplicates before enforcing uniqueness.
    this.deduplicate();

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_email_webhook
        ON subscriptions (email, webhook_url);
    `);
  }

  /**
   * Remove duplicate subscriptions, keeping the earliest row (lowest id)
   * for each (email, webhook_url) pair. Returns the number of rows deleted.
   */
  deduplicate(): number {
    const result = this.db
      .prepare(
        `DELETE FROM subscriptions
         WHERE id NOT IN (
           SELECT MIN(id) FROM subscriptions GROUP BY email, webhook_url
         )`
      )
      .run();
    return result.changes;
  }

  // ---------------------------------------------------------------------------
  // CRUD
  // ---------------------------------------------------------------------------

  /**
   * Persist a new subscription.
   * Throws if a subscription with the same email already exists.
   * Throws `UnknownContractError` (status 400) if `contractId` is provided
   * but is not in the configured allowlist.
   */
  add(sub: NewSubscription): SubscriptionRecord {
    if (sub.contractId !== undefined) {
      validateContractId(sub.contractId);
    }

    const now = Date.now();
    let result: Database.RunResult;
    try {
      result = this.db
        .prepare(
          'INSERT INTO subscriptions (email, webhook_url, created_at) VALUES (?, ?, ?)'
        )
        .run(sub.email, sub.webhookUrl, now);
    } catch (err) {
      // Guard against races that slip past the pre-check: the UNIQUE index
      // on (email, webhook_url) will reject the insert.
      if (
        err instanceof Error &&
        /UNIQUE constraint failed/i.test(err.message)
      ) {
        throw new DuplicateSubscriptionError(sub.email, sub.webhookUrl);
      }
      throw err;
    }

    return {
      id: result.lastInsertRowid as number,
      email: sub.email,
      webhookUrl: sub.webhookUrl,
      contractId: sub.contractId,
      createdAt: now,
    };
  }

  /** Retrieve all subscriptions. */
  findAll(): SubscriptionRecord[] {
    const rows = this.db
      .prepare('SELECT id, email, webhook_url, created_at FROM subscriptions ORDER BY id')
      .all() as Array<{ id: number; email: string; webhook_url: string; created_at: number }>;

    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      webhookUrl: r.webhook_url,
      createdAt: r.created_at,
    }));
  }

  /** Find a single subscription by ID. Returns undefined if not found. */
  findById(id: number): SubscriptionRecord | undefined {
    const row = this.db
      .prepare('SELECT id, email, webhook_url, created_at FROM subscriptions WHERE id = ?')
      .get(id) as { id: number; email: string; webhook_url: string; created_at: number } | undefined;

    if (!row) return undefined;
    return { id: row.id, email: row.email, webhookUrl: row.webhook_url, createdAt: row.created_at };
  }

  /**
   * Delete a subscription by ID.
   * Returns true if a row was deleted, false if the ID was not found.
   */
  remove(id: number): boolean {
    const result = this.db
      .prepare('DELETE FROM subscriptions WHERE id = ?')
      .run(id);
    return result.changes > 0;
  }

  /** Close the underlying database connection (call on process exit). */
  close(): void {
    this.db.close();
  }
}

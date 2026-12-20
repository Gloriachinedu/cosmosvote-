import type { Migration } from './types';

const migration: Migration = {
  id: 2,
  name: 'comments_and_faucet_history',
  up: `
    CREATE TABLE IF NOT EXISTS proposal_comments (
      id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      wallet_address TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_proposal_comments_proposal_created
      ON proposal_comments (proposal_id, created_at);

    CREATE TABLE IF NOT EXISTS faucet_claim_history (
      id TEXT PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      amount TEXT NOT NULL,
      transaction_hash TEXT NOT NULL,
      claimed_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_faucet_claim_history_wallet_claimed
      ON faucet_claim_history (wallet_address, claimed_at_ms);
  `,
  down: `
    DROP INDEX IF EXISTS idx_faucet_claim_history_wallet_claimed;
    DROP TABLE IF EXISTS faucet_claim_history;
    DROP INDEX IF EXISTS idx_proposal_comments_proposal_created;
    DROP TABLE IF EXISTS proposal_comments;
  `,
};

export default migration;
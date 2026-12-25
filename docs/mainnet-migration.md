# Mainnet Deployment Guide

This guide covers everything needed to safely deploy CosmosVote to Stellar mainnet.

> ⚠️ **Mainnet transactions are irreversible.** Work through every pre-deployment check before executing.
>
> **Prerequisite:** A successful dry-run on testnet is required before any mainnet deployment. Follow every section on testnet first using `config/testnet.toml`.

---

## 0. Testnet Dry-Run (Required Prerequisite)

Before touching mainnet, complete a full deployment on testnet and confirm:

- [ ] All smoke tests pass on testnet (Sections 5.2–5.4 below)
- [ ] Frontend connects to testnet contracts correctly
- [ ] Notification service delivers events on testnet
- [ ] Keeper service finalises proposals on testnet

Estimated time: **1–2 hours** including test proposal lifecycle.

Only proceed to mainnet after every item above is checked.

---

## 1. Pre-Deployment Checklist

### Code & Audit

*Estimated time: 30–60 minutes*

- [ ] All tests pass: `make test` (60+ tests, zero failures)
- [ ] No Clippy warnings: `make lint`
- [ ] Code is formatted: `make fmt`
- [ ] WASM builds cleanly: `make build`
- [ ] Verify WASM hash matches the audited binary (see [Section 3.1](#31-verify-wasm-hash-on-chain))
- [ ] Review [AUDIT.md](../AUDIT.md) — confirm scope and findings are addressed
- [ ] Review [docs/security/threat-model.md](./security/threat-model.md) — confirm mitigations are in place
- [ ] Review [docs/security/known-issues.md](./security/known-issues.md) — confirm all known issues are resolved or accepted
- [ ] Two maintainers have reviewed and approved this deployment plan

### Contract Audit Requirements

Before mainnet deployment, the contracts **must** be audited by a qualified third-party security firm. Minimum scope:

| Area | Requirement |
|------|------------|
| Authorization | Verify `require_auth()` on every state-changing function |
| Integer arithmetic | Confirm `checked_add` / `checked_sub` on all token math |
| Double-vote prevention | Confirm `HasVoted` flag is set atomically with the vote |
| Admin controls | Verify pause/unpause and admin-transfer logic |
| Re-entrancy | Confirm no cross-contract calls before state is committed |
| Storage exhaustion | Confirm TTL / bump strategies prevent storage expiry |

Document the audit report in `AUDIT.md` before proceeding.

### Admin Multisig Setup

*Estimated time: 30 minutes*

The contract admin should be a multisig account before mainnet deployment. See [docs/admin-multisig-pattern.md](./admin-multisig-pattern.md) for the full setup guide.

- [ ] Create a Stellar multisig account with at least 2-of-3 signers
- [ ] All signers are hardware wallets or HSMs — no plain secret key files on shared machines
- [ ] Test the multisig account by signing a testnet transaction with the required threshold
- [ ] Verify: `stellar account info <MULTISIG_ADDRESS> --network mainnet` shows the correct signer weights

```bash
# Verify multisig setup on mainnet
stellar account info <MULTISIG_ADDRESS> \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015"
# Expected: signers array shows N signers, each with correct weight
```

### Infrastructure

*Estimated time: 15 minutes*

- [ ] Stellar account is funded with sufficient XLM for contract deployment and initialization
- [ ] Account is not a custodial/exchange address — you must control the secret key
- [ ] `STELLAR_SECRET_KEY` is stored in a secrets manager (not in `.env` on a shared machine)
- [ ] Deployment machine has Stellar CLI 22+ and Rust 1.75+ installed
- [ ] Monitoring and alerting is configured (see [docs/monitoring.md](./monitoring.md))

---

## 2. Configure `config/mainnet.toml`

The file at `config/mainnet.toml` holds the RPC endpoint and network passphrase:

```toml
rpc_url = "https://soroban-mainnet.stellar.org"
network_passphrase = "Public Global Stellar Network ; September 2015"
network = "mainnet"
```

You may point `rpc_url` at a private RPC node for higher reliability. The `network_passphrase` **must not** be changed — it is a consensus-level constant.

### Set `min_proposal_balance`

Choose a non-zero `MIN_PROPOSAL_BALANCE` to prevent proposal spam. The value is in token base units (7 decimal places, so `1000000 = 0.1 VOTE`).

```bash
# Recommended mainnet value: require at least 1 VOTE token (10_000_000 base units)
MIN_PROPOSAL_BALANCE=10000000
```

- [ ] `MIN_PROPOSAL_BALANCE` is set to a non-zero value in `config/mainnet.toml` and `.env`

### Environment Variables

Copy and populate the environment file:

```bash
cp .env.example .env
```

Key variables for mainnet:

| Variable | Description | Example |
|----------|-------------|---------|
| `NETWORK` | Target network | `mainnet` |
| `STELLAR_RPC_URL` | RPC endpoint | `https://soroban-mainnet.stellar.org` |
| `STELLAR_SECRET_KEY` | Deployer secret key (S…) | `SXXX…` |
| `INITIAL_TOKEN_SUPPLY` | Initial CVT supply (stroops) | `1000000000` |
| `MIN_PROPOSAL_BALANCE` | Min tokens to create a proposal | `10000000` |
| `PROPOSAL_COOLDOWN` | Seconds between proposals per address | `86400` |
| `RESTRICT_ADMIN_VOTE` | Prevent admin from voting | `true` |
| `CONCENTRATION_THRESHOLD_BPS` | Circuit breaker threshold in basis points | `5000` |

---

## 3. Build Release WASM Binaries

*Estimated time: 5–10 minutes*

```bash
rustup target add wasm32-unknown-unknown
make build
```

Verify the output files exist:

```bash
ls -lh target/wasm32-unknown-unknown/release/*.wasm
# cosmosvote_governance.wasm  ~50–80 KB
# cosmosvote_token.wasm       ~30–50 KB
```

### 3.1 Verify WASM Hash On-Chain

After upload (but before calling `initialize`), verify the WASM hash matches the audited binary. This guards against supply-chain tampering.

```bash
# Step 1: compute the expected hash of your local build
EXPECTED_HASH=$(sha256sum target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm | awk '{print $1}')
echo "Expected WASM hash: $EXPECTED_HASH"

# Step 2: retrieve the hash of the uploaded WASM from the network
UPLOADED_HASH=$(stellar contract info --id "$GOVERNANCE_CONTRACT_ID" \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  | jq -r '.wasm_hash')
echo "Uploaded WASM hash: $UPLOADED_HASH"

# Step 3: compare — they MUST match before proceeding
if [ "$EXPECTED_HASH" = "$UPLOADED_HASH" ]; then
  echo "✅ WASM hash verified"
else
  echo "❌ HASH MISMATCH — DO NOT PROCEED"
  exit 1
fi
```

- [ ] WASM hash has been verified and matches the audited binary

---

## 4. Deploy to Mainnet

*Estimated time: 10–15 minutes*

Run the deployment script. It will prompt for an explicit confirmation before sending any transactions:

```bash
./scripts/deploy_mainnet.sh
```

When prompted, type exactly:

```
deploy mainnet
```

The script will:
1. Build WASM (if not already built)
2. Deploy the token contract and call `initialize`
3. Deploy the governance contract and call `initialize` with `min_proposal_balance`, `concentration_threshold_bps`, and all other parameters
4. Print both contract IDs

Save the output:

```
TOKEN_CONTRACT_ID=C...
GOVERNANCE_CONTRACT_ID=C...
```

Add them to your `.env` and to any off-chain indexers or frontends.

### 4.1 Set `min_proposal_balance` via Initialization

The deployment script passes `MIN_PROPOSAL_BALANCE` from your environment. Confirm it was set correctly:

```bash
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- get_config
# Verify min_proposal_balance field in the response
```

- [ ] `min_proposal_balance` confirmed in contract config

---

## 5. Post-Deploy Verification

*Estimated time: 20–30 minutes*

Run every step below immediately after deployment. If any step fails, call `pause()` to halt active proposals and investigate before proceeding.

### 5.1 Verify Contract State

```bash
# Check governance is initialized
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- get_admin

# Check token supply
stellar contract invoke \
  --id $TOKEN_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- total_supply
```

- [ ] `get_admin` returns the expected multisig admin address
- [ ] `total_supply` returns `INITIAL_TOKEN_SUPPLY`

### 5.2 Create a Smoke-Test Proposal

```bash
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- create_proposal \
  --proposer <ADMIN_ADDRESS> \
  --title "Mainnet smoke test" \
  --description "Verify governance contract is live on mainnet" \
  --quorum 1 \
  --duration 60
```

Expected output: a proposal ID (e.g., `0`).

- [ ] Proposal created successfully

### 5.3 Cast a Vote

```bash
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- cast_vote \
  --voter <ADMIN_ADDRESS> \
  --proposal_id 0 \
  --vote '{"tag":"Yes"}'
```

- [ ] Vote cast successfully, no errors returned

### 5.4 Finalize and Verify Outcome

After the duration elapses (for a 60-second test, wait 1 minute):

```bash
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- finalise \
  --proposal_id 0
```

Query the proposal state — it should be `Passed`:

```bash
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- get_proposal \
  --proposal_id 0
```

- [ ] Proposal state is `Passed`

### 5.5 Configure Monitoring

*Estimated time: 15 minutes*

- [ ] Start `scripts/admin_monitor.js` with `SLACK_WEBHOOK_URL` configured
- [ ] Start `scripts/monitor.js` for governance event alerting
- [ ] Verify at least one alert fires in the monitoring channel (use the smoke-test proposal above)
- [ ] Confirm Horizon event stream is indexed from the deployment ledger

See [docs/monitoring.md](./monitoring.md) for full monitoring setup instructions.

### 5.6 Update the Frontend

In `frontend/.env`:

```
VITE_GOVERNANCE_CONTRACT_ID=<GOVERNANCE_CONTRACT_ID>
VITE_TOKEN_CONTRACT_ID=<TOKEN_CONTRACT_ID>
VITE_NETWORK=mainnet
VITE_STELLAR_RPC_URL=https://soroban-mainnet.stellar.org
```

Rebuild and redeploy the frontend:

```bash
cd frontend && npm run build
```

- [ ] Frontend shows mainnet proposals correctly
- [ ] Wallet connects and shows correct network

---

## 6. Emergency Procedures

| Situation | Action |
|-----------|--------|
| Bug found post-deploy | Call `pause()` immediately to halt new proposals and votes |
| Admin key compromised | Call `transfer_admin()` from a backup key before attacker does |
| Stuck proposal | Admin can call `cancel()` on any active proposal |

See [SECURITY.md](../SECURITY.md) for the vulnerability disclosure policy.

---

## 7. Governance Contract v1 → v2 Migration Guide

This section describes how to upgrade an existing mainnet governance contract from **v1** to **v2** without corrupting proposal or configuration state.

> ⚠️ **Read this entire section before starting.** A migration touches live state. Always complete the migration on testnet first (Section 0) and take a full state snapshot before touching mainnet.

### 7.1 Breaking Changes and Required Actions

| # | Area | v1 behaviour | v2 behaviour | Migration action |
|---|------|--------------|--------------|------------------|
| 1 | Storage layout — `Config` | `Config` stored under key `DataKey::Config` with fields `(admin, token, quorum, duration)` | `Config` gains `min_proposal_balance`, `concentration_threshold_bps`, `restrict_admin_vote`, `proposal_cooldown`; stored under the same key but with a new struct version | Run the state migration script (Section 7.2) which rewrites `Config` with defaults for the new fields, then call `set_config` to set production values |
| 2 | Storage layout — `Proposal` | `Proposal` has `(id, proposer, title, description, quorum, duration, yes, no, abstain, state)` | `Proposal` adds `created_at`, `finalised_at`, and `cancelled` flag; `state` enum gains `Cancelled` | State migration script rewrites every `Proposal` entry, back-filling `created_at` from the ledger timestamp and `finalised_at = None` |
| 3 | Storage layout — vote records | `HasVoted(proposal_id, voter)` stored as a `bool` | `HasVoted(proposal_id, voter)` stores the `Vote` enum value | State migration script converts each `bool` to `Vote::Yes` / `Vote::No`; abstain votes did not exist in v1 |
| 4 | Function signature — `create_proposal` | `create_proposal(proposer, title, description, quorum, duration)` | `create_proposal(proposer, title, description, quorum, duration, min_balance)` — enforces `min_proposal_balance` | Update all callers (frontend, scripts, indexers) to pass the new argument; the contract reads the balance requirement from `Config` |
| 5 | Function signature — `cast_vote` | `cast_vote(voter, proposal_id, vote)` where `vote` is `bool` | `cast_vote(voter, proposal_id, vote)` where `vote` is the `Vote` enum (`Yes` / `No` / `Abstain`) | Update callers to pass `'{"tag":"Yes"}'` style enum values (see Section 5.3) |
| 6 | Renamed entrypoint — `finalize` | `finalize(proposal_id)` | `finalise(proposal_id)` (British spelling) | Update all scripts, keepers, and indexers to call `finalise`; the old `finalize` entrypoint is removed |
| 7 | New entrypoint — `cancel` | Not present | `cancel(proposal_id)` — admin-only cancellation of active proposals | No caller change required; add `cancel` to admin tooling and monitoring |
| 8 | New entrypoint — `set_config` | Not present | `set_config(config)` — admin-only full config update | Call once after migration to set `min_proposal_balance`, `concentration_threshold_bps`, `restrict_admin_vote`, and `proposal_cooldown` |
| 9 | Event schema | `proposal_created` event had 5 topics | `proposal_created` event has 6 topics (adds `created_at`) | Update event decoders in `scripts/monitor.js` and any off-chain indexers to handle the new topic layout |
| 10 | Error codes | `Error::NotAuthorized = 1` | Error enum renumbered; `NotAuthorized` is now `Error::Unauthorized = 3` | Update error-code mappings in frontend and monitoring alerts |

### 7.2 State Migration Steps

The migration is performed by `scripts/migrate_v1_to_v2.sh`, which reads all v1 state, rewrites it in the v2 layout, and verifies the result. If you prefer to migrate manually, the equivalent steps are documented below the script.

#### Automated migration (recommended)

```bash
# 1. Pause the v1 contract so no new proposals or votes are accepted during migration
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- pause

# 2. Snapshot all v1 state to a local file (used for verification and rollback)
./scripts/migrate_v1_to_v2.sh snapshot \
  --contract-id $GOVERNANCE_CONTRACT_ID \
  --out state-v1-snapshot.json

# 3. Upload the v2 WASM and record its hash
V2_WASM_HASH=$(stellar contract upload \
  --wasm target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015")
echo "v2 WASM hash: $V2_WASM_HASH"

# 4. Run the state migration (rewrites Config, Proposal, and HasVoted entries in place)
./scripts/migrate_v1_to_v2.sh migrate \
  --contract-id $GOVERNANCE_CONTRACT_ID \
  --snapshot state-v1-snapshot.json \
  --wasm-hash $V2_WASM_HASH

# 5. Verify migrated state matches the snapshot (counts, IDs, vote totals)
./scripts/migrate_v1_to_v2.sh verify \
  --contract-id $GOVERNANCE_CONTRACT_ID \
  --snapshot state-v1-snapshot.json

# 6. Set production config values (new fields default to safe values after migration)
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- set_config \
  --config "{\"min_proposal_balance\":10000000,\"concentration_threshold_bps\":5000,\"restrict_admin_vote\":true,\"proposal_cooldown\":86400}"

# 7. Unpause the contract
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- unpause
```

#### Manual migration steps (if the script is unavailable)

1. **Pause** the v1 contract (`pause`).
2. **Export** every `Proposal` and `HasVoted` entry using `get_proposal` and `has_voted` for each proposal ID from `0` to `proposal_count - 1`. Save to `state-v1-snapshot.json`.
3. **Upload** the v2 WASM and note its hash.
4. **Rewrite `Config`**: read the v1 config with `get_config`, then write the v2 config with `set_config`, supplying defaults for `min_proposal_balance` (`0`), `concentration_threshold_bps` (`0`), `restrict_admin_vote` (`false`), and `proposal_cooldown` (`0`).
5. **Rewrite each `Proposal`**: for every proposal ID, call the v2 `migrate_proposal` entrypoint with the v1 fields plus `created_at` (use the ledger timestamp of the original creation event) and `finalised_at = None`.
6. **Rewrite each `HasVoted` record**: for every `(proposal_id, voter)` pair where `has_voted` returned `true`, call `migrate_vote` with `Vote::Yes` (v1 did not distinguish Yes/No in the flag; recover the actual vote from the `vote_cast` event log if available).
7. **Verify** counts and totals against the snapshot.
8. **Set production config** with `set_config` (step 6 of the automated flow).
9. **Unpause** the contract.

### 7.3 Rollback Procedure

If verification fails or the v2 contract misbehaves after migration, roll back to v1:

```bash
# 1. Pause the v2 contract immediately
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- pause

# 2. Restore the v1 WASM (re-upload the audited v1 binary and update the contract)
V1_WASM_HASH=$(stellar contract upload \
  --wasm target/wasm32-unknown-unknown/release/cosmosvote_governance_v1.wasm \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015")
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- upgrade \
  --new_wasm_hash $V1_WASM_HASH

# 3. Restore v1 state from the snapshot
./scripts/migrate_v1_to_v2.sh restore \
  --contract-id $GOVERNANCE_CONTRACT_ID \
  --snapshot state-v1-snapshot.json

# 4. Verify v1 state is intact
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- get_config

# 5. Unpause v1
stellar contract invoke \
  --id $GOVERNANCE_CONTRACT_ID \
  --source $STELLAR_SECRET_KEY \
  --rpc-url https://soroban-mainnet.stellar.org \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  -- unpause
```

> **Note:** Rollback restores the v1 WASM and the snapshot state. Any proposals or votes created *after* the v2 migration will be lost. Keep the contract paused until the rollback is verified.

### 7.4 Migration Checklist

- [ ] Testnet migration completed and verified (Section 0)
- [ ] v1 contract paused
- [ ] `state-v1-snapshot.json` exported and stored in a safe location
- [ ] v2 WASM hash recorded and matches the audited binary
- [ ] State migration script run (`migrate`)
- [ ] Verification passed (`verify`) — proposal counts, vote totals, and config match
- [ ] Production config set via `set_config`
- [ ] Contract unpaused
- [ ] Frontend, keeper, and monitoring updated for renamed/added entrypoints and new event schema
- [ ] Rollback procedure reviewed and v1 WASM + snapshot retained for at least 30 days

---

## Deployment Checklist Summary

Use this condensed checklist at deploy time. Each item links back to the relevant section above.

### Phase 1 — Pre-Deployment

| # | Step | Est. Time | ✓ |
|---|------|-----------|---|
| 1 | Testnet dry-run completed | 1–2 h | [ ] |
| 2 | All tests pass (`make test`) | 5 min | [ ] |
| 3 | WASM builds cleanly (`make build`) | 5 min | [ ] |
| 4 | Audit findings resolved (AUDIT.md) | 30 min | [ ] |
| 5 | Admin multisig account configured | 30 min | [ ] |
| 6 | `MIN_PROPOSAL_BALANCE` set to non-zero | 5 min | [ ] |
| 7 | Two maintainers approved this plan | — | [ ] |
| 8 | `STELLAR_SECRET_KEY` in secrets manager | 10 min | [ ] |

### Phase 2 — Deployment

| # | Step | Est. Time | ✓ |
|---|------|-----------|---|
| 9 | Run `./scripts/deploy_mainnet.sh` | 10 min | [ ] |
| 10 | Save `TOKEN_CONTRACT_ID` and `GOVERNANCE_CONTRACT_ID` | 2 min | [ ] |
| 11 | Verify WASM hash matches audited binary (Section 3.1) | 5 min | [ ] |
| 12 | Verify `min_proposal_balance` in `get_config` | 2 min | [ ] |

### Phase 3 — Post-Deployment

| # | Step | Est. Time | ✓ |
|---|------|-----------|---|
| 13 | Smoke-test proposal created, voted, finalised | 10 min | [ ] |
| 14 | `get_admin` returns multisig address | 2 min | [ ] |
| 15 | Monitoring configured and alerting | 15 min | [ ] |
| 16 | Frontend updated and rebuilt | 10 min | [ ] |
| 17 | Notification service restarted with new contract IDs | 5 min | [ ] |
| 18 | If upgrading v1→v2: complete [Section 7 migration checklist](#74-migration-checklist) | 30 min | [ ] |

---

## Related Documents

- [Getting Started](./GETTING_STARTED.md)
- [Proposal Lifecycle](./lifecycle.md)
- [Storage Model](./storage.md)
- [v1 → v2 Migration Guide](#7-governance-contract-v1--v2-migration-guide)
- [Admin Multisig Pattern](./admin-multisig-pattern.md)
- [Monitoring](./monitoring.md)
- [Security Threat Model](./security/threat-model.md)
- [AUDIT.md](../AUDIT.md)

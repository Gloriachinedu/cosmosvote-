# CosmosVote Operational Runbook

Common operational tasks for administrators of the CosmosVote governance contract.

**Prerequisites** — all commands require these environment variables:

```bash
export GOVERNANCE_CONTRACT_ID=<your-governance-contract-id>
export STELLAR_SECRET_KEY=<your-admin-secret-key>
export STELLAR_RPC_URL=<rpc-url>               # e.g. https://soroban-testnet.stellar.org
export NETWORK_PASSPHRASE="Test SDF Network ; September 2015"  # or mainnet passphrase
```

---

## 1. Pause the Contract

Stops all state-changing operations (create proposal, cast vote, finalize, execute, cancel). Use during incidents or upgrades.

```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- pause \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")"
```

**Verify:** any non-read call should return error `40 ContractPaused`.

---

## 2. Unpause the Contract

Resumes normal operations after a pause.

```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- unpause \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")"
```

---

## 3. Update Quorum on an Active Proposal

Adjusts the quorum threshold on a proposal that is still **Active and has received zero votes**.

```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- update_quorum \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")" \
  --proposal_id <PROPOSAL_ID> \
  --new_quorum <NEW_QUORUM>
```

Replace `<PROPOSAL_ID>` with the target proposal's numeric ID and `<NEW_QUORUM>` with the new minimum vote-weight threshold (must be > 0 and ≤ total token supply).

---

## 4. Transfer Admin (Two-Step)

Admin transfer is a two-step process to prevent accidental loss of admin access.

**Step 1 — current admin initiates the transfer:**

```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- transfer_admin \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")" \
  --new_admin <NEW_ADMIN_ADDRESS>
```

**Step 2 — new admin accepts** (signed by the new admin's key):

```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$NEW_ADMIN_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- accept_admin \
  --pending_admin <NEW_ADMIN_ADDRESS>
```

The transfer is only complete after Step 2. Until then, the original admin retains control.

---

## 5. Deploy a New Contract Version

### 5a. In-Place WASM Upgrade (recommended for preserving contract ID)

Upgrades the contract bytecode in-place, keeping the same contract ID and all on-chain state. Use this when the storage schema is unchanged or only additive.

```bash
# 1. Build the new WASM
make build

# 2. Upload the new WASM to the network and capture the hash
NEW_WASM_HASH=$(stellar contract upload \
  --wasm target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" | jq -r '.hash')

echo "New WASM hash: $NEW_WASM_HASH"

# 3. (Optional but recommended) Pause before upgrading
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- pause \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")"

# 4. Invoke the upgrade entrypoint (admin only)
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- upgrade \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")" \
  --new_wasm_hash "$NEW_WASM_HASH"

# 5. Verify state is preserved
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- get_config

stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- proposal_count

# 6. Unpause (if paused in step 3)
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- unpause \
  --admin "$(stellar keys address "$STELLAR_SECRET_KEY")"
```

### 5b. Fresh Deploy (new contract ID)

```bash
# 1. Build the updated WASM
cargo build --release --target wasm32-unknown-unknown

# 2. Deploy new token contract (if changed)
NEW_TOKEN_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/cosmosvote_token.wasm \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE")

# 3. Deploy new governance contract
NEW_GOV_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE")

# 4. Initialize governance
ADMIN_ADDRESS=$(stellar keys address "$STELLAR_SECRET_KEY")
stellar contract invoke \
  --id "$NEW_GOV_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- initialize \
  --admin "$ADMIN_ADDRESS" \
  --voting_token "$NEW_TOKEN_ID" \
  --min_proposal_balance 0 \
  --proposal_cooldown 0 \
  --restrict_admin_vote false

echo "New governance contract: $NEW_GOV_ID"
```

Update `GOVERNANCE_CONTRACT_ID` and `TOKEN_CONTRACT_ID` in your `.env` file after deployment. Pause the old contract before cutting over.

---

## Troubleshooting

| Error | Code | Cause | Fix |
|-------|------|-------|-----|
| `ContractPaused` | 40 | Contract is paused | Run `unpause` first |
| `NotPaused` | 41 | Calling `unpause` on an already-active contract | No action needed |
| `NotAdmin` | 30 | `--source` key is not the current admin | Use the correct admin key |
| `NoPendingAdmin` | — | Calling `accept_admin` with no pending transfer | Run `transfer_admin` first |
| `NotPendingAdmin` | — | `accept_admin` caller does not match pending admin | Use the exact address set in `transfer_admin` |
| `ProposalNotFound` | 10 | Invalid `--proposal_id` | Verify the proposal ID exists |
| `ProposalNotActive` | 11 | `update_quorum` called on a non-Active proposal | Only active proposals can be updated |
| `QuorumUpdateNotAllowed` | — | Proposal already has votes | Quorum can only be changed before any votes are cast |
| `QuorumExceedsSupply` | 16 | `new_quorum` > total token supply | Lower the quorum value |
| `AlreadyInitialized` | 1 | `initialize` called on an already-initialized contract | Deploy a fresh contract instead |

For the full error reference see [docs/errors.md](./errors.md).

---

## Post-Incident Procedure

### When to write a postmortem

A postmortem is **required** for any incident that:

- causes user-visible impact (failed votes, unreadable proposals, stalled finalization), or
- requires an emergency response (pause, key rotation, contract redeploy, RPC failover), or
- is classified P0 or P1 under the [SLA targets](#incident-response) above.

The postmortem must be opened **within 48 hours of resolution** (not of detection). P2 incidents with no user-visible impact may be documented as a comment on the tracking issue instead, at the on-call maintainer's discretion.

### Who writes and approves

| Role | Responsibility |
|------|----------------|
| **Incident commander** (the on-call maintainer who led the response) | Drafts the postmortem and opens the PR. |
| **Team** | Reviews the draft via pull request; comments on timeline accuracy, contributing factors, and action items. |
| **Maintainer / on-call lead** | Approves and merges the PR. A postmortem is not "published" until it is merged to `main`. |

The review is blameless: focus on systems and process, never on individuals.

### Where it is published

1. Copy the template and fill in every section:
   ```bash
   cp docs/postmortem-template.md docs/postmortems/YYYY-MM-DD-<slug>.md
   ```
   Use the incident date (`YYYY-MM-DD`) and a short kebab-case slug, e.g. `2024-03-15-rpc-outage.md`.
2. Open a PR that adds the file. The PR description must link the postmortem and the originating incident issue.
3. After merge, link the postmortem from the incident issue and close the issue.

See [docs/postmortem-template.md](./postmortem-template.md) for the full template and guidance.
For a completed example (hypothetical RPC outage), see [docs/postmortems/2024-03-15-rpc-outage.md](./postmortems/2024-03-15-rpc-outage.md).

### Tracking action items

Every action item in the postmortem becomes a **GitHub issue**:

- Apply the `postmortem` label to each issue.
- Link the issue back to the postmortem doc (in the issue body) and link the issue from the postmortem's Action Items table.
- Assign an **owner** and a **due date** to every issue — no action item is accepted without both.
- Track the issues to completion; the incident commander reviews open `postmortem` issues at the next team sync.

The `postmortem` label must exist in the repository. Create it once via **GitHub → Issues → Labels → New label** (name: `postmortem`, colour of your choice), or from the CLI:

```bash
gh label create postmortem --description "Action items and follow-ups from incident postmortems" --color FBCA04
```

---

## Deployment Procedure

Use this section when deploying CosmosVote contracts to testnet or mainnet for the first time, or when upgrading to a new version.

### Pre-Flight Checks

Complete every item before running any deployment script.

- [ ] **Environment variables set** — all required vars are exported:
  ```bash
  echo "$GOVERNANCE_CONTRACT_ID" "$TOKEN_CONTRACT_ID" "$STELLAR_SECRET_KEY" \
       "$STELLAR_RPC_URL" "$NETWORK_PASSPHRASE"
  ```
  None of the above should be blank.
- [ ] **Tests passing** — the full test suite is green:
  ```bash
  make test
  ```
- [ ] **Backup taken** — export the current contract state (proposal IDs, quorum settings, admin address) and save it off-chain before any upgrade:
  ```bash
  stellar contract invoke --id "$GOVERNANCE_CONTRACT_ID" \
    --rpc-url "$STELLAR_RPC_URL" \
    --network-passphrase "$NETWORK_PASSPHRASE" \
    -- get_config
  ```
- [ ] **Quorum config verified** — confirm `min_quorum_bps` and per-proposal quorums are correct for this network (testnet vs. mainnet values differ).
- [ ] **Old contract paused** (upgrades only) — pause the existing contract before deploying the replacement (see [Section 1](#1-pause-the-contract)).

### Step-by-Step Deployment

1. **Build WASM binaries:**
   ```bash
   make build
   # Artifacts: target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm
   #            target/wasm32-unknown-unknown/release/cosmosvote_token.wasm
   ```

2. **Run the deployment script:**
   - Testnet / local:
     ```bash
     bash scripts/deploy.sh
     ```
   - Mainnet:
     ```bash
     bash scripts/deploy_mainnet.sh
     ```
   Both scripts print the new `CONTRACT_ID` values on success.

3. **Record the new contract IDs** returned by the script and update `.env`:
   ```bash
   GOVERNANCE_CONTRACT_ID=<new-gov-id>
   TOKEN_CONTRACT_ID=<new-token-id>
   ```

4. **Initialize the governance contract** (fresh deploy only — skip for upgrades that reuse an existing instance):
   ```bash
   stellar contract invoke \
     --id "$GOVERNANCE_CONTRACT_ID" \
     --source "$STELLAR_SECRET_KEY" \
     --rpc-url "$STELLAR_RPC_URL" \
     --network-passphrase "$NETWORK_PASSPHRASE" \
     -- initialize \
     --admin "$(stellar keys address "$STELLAR_SECRET_KEY")" \
     --voting_token "$TOKEN_CONTRACT_ID" \
     --min_proposal_balance 0 \
     --proposal_cooldown 0 \
     --min_quorum_bps <BPS> \
     --restrict_admin_vote false
   ```

5. **Unpause** (upgrades only — if old contract was paused in pre-flight):
   ```bash
   # Unpause the NEW contract if it was deployed in paused state
   # (fresh deploys are unpaused by default)
   ```

6. **Verify WASM build integrity** using the test script:
   ```bash
   bash scripts/test_wasm.sh
   ```

### Post-Flight Checks

Perform these checks immediately after deployment completes.

- [ ] **Health check** — confirm the contract responds to a read call:
  ```bash
  stellar contract invoke \
    --id "$GOVERNANCE_CONTRACT_ID" \
    --rpc-url "$STELLAR_RPC_URL" \
    --network-passphrase "$NETWORK_PASSPHRASE" \
    -- get_config
  ```
  Expected: returns the config struct without error.
- [ ] **Event emission test** — create a test proposal and verify an `proposal_created` event appears in the Horizon event stream:
  ```bash
  stellar events --network testnet \
    --contract-id "$GOVERNANCE_CONTRACT_ID" \
    --start-ledger <DEPLOY_LEDGER>
  ```
- [ ] **Active proposals still accessible** (upgrades only) — query each known active proposal ID and confirm status is still `Active`:
  ```bash
  stellar contract invoke \
    --id "$GOVERNANCE_CONTRACT_ID" \
    --rpc-url "$STELLAR_RPC_URL" \
    --network-passphrase "$NETWORK_PASSPHRASE" \
    -- get_proposal --proposal_id <ID>
  ```
- [ ] **Frontend connected** — update `VITE_GOVERNANCE_CONTRACT_ID` and `VITE_TOKEN_CONTRACT_ID` in `frontend/.env`, restart the dev server, and confirm proposals load.
- [ ] **Notification service updated** — restart the notification service with the new contract ID so it resumes event polling from the correct ledger.


---

## Incident Response

This section documents the response procedures for the three most likely production incidents. Each playbook includes step-by-step actions, an owner assignment, and SLA targets.

> **Escalation contacts**
>
> | Role | Contact | Availability |
> |------|---------|-------------|
> | On-call maintainer | See private oncall roster (internal) | 24/7 for P0/P1 |
> | Security lead | joymercy7879@gmail.com | Within 24 h |
> | Stellar Foundation support | https://stellar.org/developers | Business hours |
>
> **SLA targets**
>
> | Severity | First response | Mitigation | Full resolution |
> |----------|---------------|------------|-----------------|
> | P0 (critical — funds at risk) | 1 hour | 4 hours | 24 hours |
> | P1 (high — service degraded) | 4 hours | 24 hours | 72 hours |
> | P2 (medium — partial impact) | 24 hours | 72 hours | 7 days |

---

### IR-1 — Admin Key Compromise

**Trigger:** Evidence that the admin private key (or the deployer wallet seed phrase) has been exposed, leaked in a repository, or used by an unauthorized party.

**Severity:** P0

**Owner:** Security lead + on-call maintainer

#### Detection Signals

- Unexpected `transfer_admin`, `pause`, or `cancel` transactions on-chain that the admin did not initiate.
- Admin key found in a public git repository, Slack message, or log file.
- Wallet seed phrase or `.env` file accidentally committed.

#### Step-by-Step Response

| # | Action | Owner | Command / Notes |
|---|--------|-------|-----------------|
| 1 | **Pause the contract immediately** using any remaining admin access. | On-call | `stellar contract invoke ... -- pause --admin <ADMIN_ADDR>` (see [Section 1](#1-pause-the-contract)) |
| 2 | **Revoke the compromised key** from all CI/CD secrets, GitHub Actions, and server environments. | Security lead | GitHub → Settings → Secrets. Remove and rotate. |
| 3 | **Generate a new admin keypair** on an air-gapped machine. Never store the seed phrase in plaintext. | Security lead | `stellar keys generate new-admin --network testnet` |
| 4 | **Initiate two-step admin transfer** to the new keypair using the compromised key — if it still has access. | On-call + Security lead | See [Section 4 — Transfer Admin](#4-transfer-admin-two-step). Accept with the new key. |
| 5 | **If the compromised key can no longer transfer admin**, treat this as a total admin loss incident and redeploy (see IR-2). | Security lead | — |
| 6 | **Audit on-chain history** for unauthorized transactions during the window of compromise. Export all events from the deployment ledger. | On-call | `stellar events --network mainnet --contract-id $GOVERNANCE_CONTRACT_ID --start-ledger <DEPLOY_LEDGER>` |
| 7 | **Assess proposal state.** Cancel any proposals that may have been created or manipulated by the attacker. | Security lead | `-- cancel --admin <NEW_ADMIN> --proposal_id <ID>` |
| 8 | **Unpause the contract** once the new admin is in place and the audit is complete. | On-call | `-- unpause --admin <NEW_ADMIN_ADDR>` |
| 9 | **Notify the community** via the project's communication channel (Discord, forum, etc.) with a timeline and impact summary. | Security lead | — |
| 10 | **Write a postmortem** using the template in [docs/postmortem-template.md](./postmortem-template.md). | On-call | Due within 48 h of resolution. |

#### Prevention

- Never commit `.env` files; use `.gitignore` and CI/CD secret management.
- Use hardware wallets or HSMs for mainnet admin keys.
- Enable multi-signature via the admin multisig pattern: [docs/admin-multisig-pattern.md](./admin-multisig-pattern.md).
- Rotate keys on a scheduled basis (annually at minimum).

---

### IR-2 — Critical Contract Bug

**Trigger:** Discovery of a bug in the governance or token contract that could lead to incorrect vote tallying, unauthorized fund disbursement, re-initialization, or any other loss of integrity.

**Severity:** P0 (funds at risk or vote integrity compromised) / P1 (logic error with no immediate fund risk)

**Owner:** On-call maintainer + Security lead

#### Detection Signals

- A security researcher or user reports unexpected contract behavior.
- CI fuzz testing uncovers a panic or arithmetic overflow path.
- On-chain monitoring alerts fire for anomalous event sequences.
- A `finalise` call produces a result inconsistent with the vote record.

#### Step-by-Step Response

| # | Action | Owner | Command / Notes |
|---|--------|-------|-----------------|
| 1 | **Pause the contract immediately** to halt all state-changing operations. | On-call | `-- pause --admin <ADMIN_ADDR>` |
| 2 | **Triage the bug** — reproduce locally with a unit test. Determine which functions are affected and whether funds are at risk. | On-call | `cargo test -p cosmosvote-governance -- <test_name>` |
| 3 | **Classify severity.** If funds can be drained or votes manipulated, treat as P0 and escalate immediately. | Security lead | — |
| 4 | **Preserve all affected proposal and vote state** off-chain before any further action. | On-call | `stellar contract invoke ... -- get_proposal --proposal_id <ID>` for each active proposal. |
| 5 | **Develop a fix** in a private branch. Do not push to main until the fix is verified. | On-call | Follow the standard development workflow in [CONTRIBUTING.md](../CONTRIBUTING.md). |
| 6 | **Run the full test suite** including fuzz and property-based tests. | On-call | `make test && cargo test prop_` |
| 7 | **Deploy the patched contract** to testnet and run integration tests. | On-call | `bash scripts/deploy.sh` (testnet), then `make test-integration` |
| 8 | **Deploy to mainnet** after testnet validation. Keep the old contract paused until the new one is live. | On-call + Security lead | `bash scripts/deploy_mainnet.sh` |
| 9 | **Migrate active proposals** if necessary. Cancelled proposals cannot be restored; coordinate with affected proposers. | Security lead | — |
| 10 | **Unpause the new contract** and verify with post-flight checks. | On-call | See [Post-Flight Checks](#post-flight-checks) |
| 11 | **Publish a security advisory** on GitHub and notify users via the community channel. | Security lead | GitHub → Security → Advisories |
| 12 | **Write a postmortem** using [docs/postmortem-template.md](./postmortem-template.md). | On-call | Due within 48 h of resolution. |

#### Notes

- Soroban contracts are **not upgradeable in place**; a fix requires deploying a new contract and migrating state.
- The treasury contract is independent — if only the treasury has a bug, only it needs redeployment.
- See [docs/security/threat-model.md](./security/threat-model.md) for the full threat model and known limitations.

---

### IR-3 — Denial of Service Against RPC

**Trigger:** The Soroban RPC endpoint used by the frontend and notification service becomes unavailable or extremely slow, preventing users from reading proposals or submitting votes.

**Severity:** P1

**Owner:** On-call maintainer

#### Detection Signals

- Monitoring alert fires for RPC response time > 10 s or HTTP 5xx rate > 10%.
- Users report that proposals are not loading or transactions are not confirming.
- The notification service logs repeated `fetch` failures or timeouts.

#### Step-by-Step Response

| # | Action | Owner | Command / Notes |
|---|--------|-------|-----------------|
| 1 | **Confirm the outage** by testing the RPC endpoint directly. | On-call | `curl -X POST "$STELLAR_RPC_URL" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'` Expected: `{"status":"healthy"}` |
| 2 | **Check the Stellar status page** for network-wide incidents. | On-call | https://stellarstatus.com |
| 3 | **Switch to a backup RPC endpoint.** Update `STELLAR_RPC_URL` / `VITE_STELLAR_RPC_URL` in the deployment environment. | On-call | Public endpoints: `https://soroban-testnet.stellar.org` (testnet), `https://soroban-mainnet.stellar.org` (mainnet). Alternatively, run a self-hosted RPC node. |
| 4 | **Restart the frontend** with the new endpoint and verify proposals load. | On-call | `npm run build && npm run preview` (or redeploy to CDN) |
| 5 | **Restart the notification service** with the updated `STELLAR_RPC_URL`. | On-call | `docker compose restart notification` or equivalent |
| 6 | **Restart the keeper service** so finalization continues. | On-call | `docker compose restart keeper` |
| 7 | **Monitor for recovery.** Once the primary endpoint is restored, optionally switch back. | On-call | Re-run health check from step 1. |
| 8 | **Notify users** if the outage lasted more than 15 minutes. Post a status update in the community channel. | On-call | — |
| 9 | **Document the incident** — log start time, end time, root cause (if known), and the RPC endpoint switched to. | On-call | Append to [docs/postmortem-template.md](./postmortem-template.md) or open a GitHub issue. |

#### Prevention

- Configure at least two RPC endpoints in the deployment and implement automatic failover.
- Set up uptime monitoring with alerts for the primary RPC endpoint (see [docs/monitoring.md](./monitoring.md)).
- Run a dedicated Soroban RPC node for mainnet if uptime SLAs are critical.

---

### Incident Response Quick Reference

| Scenario | First action | Key doc |
|----------|-------------|---------|
| Admin key compromised | Pause the contract | IR-1 above |
| Critical contract bug | Pause the contract | IR-2 above |
| RPC unavailable | Switch to backup endpoint | IR-3 above |
| Unknown / multi-vector | Pause the contract as a precaution | See [Section 1](#1-pause-the-contract) |

For all P0 incidents, open a private GitHub security advisory immediately:
**GitHub repo → Security → Advisories → New draft advisory.**

See also: [docs/security/threat-model.md](./security/threat-model.md) | [SECURITY.md](../SECURITY.md)

---

## On-Call Runbook

This section is the first thing to open when an alert wakes you up. It maps every alert defined in [`monitoring/alerts.yml`](../monitoring/alerts.yml) to a response procedure, and then walks through the three most common real-world scenarios in detail.

> **Review requirement:** this runbook is only considered complete once it has been **reviewed and validated by at least one other team member** (a dry-run walkthrough of each procedure is recommended). Record the reviewer and date in the PR that updates this section.

### How to use this runbook

Every alert follows the same four-step shape:

1. **Acknowledge** — claim the alert in Grafana / PagerDuty so the team knows it is being handled, and note the start time.
2. **Diagnose** — confirm the alert is real (not a monitoring artefact) and identify the failing component.
3. **Remediate** — apply the documented fix, or the safest mitigation (usually pausing the contract, see [Section 1](#1-pause-the-contract)).
4. **Escalate** — if the fix is not effective within the SLA window, or the incident is P0/P1, page the escalation contacts listed under [Incident Response](#incident-response).

Background on the metrics, dashboards and alert thresholds lives in [docs/monitoring.md](./monitoring.md).

### Alert → procedure index

| Alert | Source | Severity | Procedure |
|-------|--------|----------|-----------|
| `HighRpcLatency` | `monitoring/alerts.yml` | P1 | [A-1](#a-1--highrpclatency) |
| `HighRpcErrorRate` | `monitoring/alerts.yml` | P1 | [A-2](#a-2--highrpcerrorrate) |
| `EventPollingLag` | `monitoring/alerts.yml` | P1 | [A-3](#a-3--eventpollinglag) |
| `RpcTargetDown` | `monitoring/alerts.yml` | P0 | [A-4](#a-4--rpctargetdown) |
| `NoProposalsFinalised` | `monitoring/alerts.yml` | P1 | [A-5](#a-5--noproposalsfinalised) |
| `HighFaucetErrorRate` | `monitoring/alerts.yml` | P1 | [A-6](#a-6--highfauceterrorrate) |
| `SUSPICIOUS_ADMIN_CHANGES` | monitor anomaly | P0 | [A-7](#a-7--suspicious_admin_changes) |
| `LARGE_TOKEN_TRANSFER` | monitor anomaly | P1 | [A-8](#a-8--large_token_transfer) |
| `RAPID_VOTE_BURST` | monitor anomaly | P1 | [A-9](#a-9--rapid_vote_burst) |
| `PROPOSAL_CANCELLED` | monitor anomaly | P2 | [A-10](#a-10--proposal_cancelled) |
| `CONTRACT_PAUSED` | monitor anomaly | P1 | [A-11](#a-11--contract_paused) |
| `TOKEN_MINTED` | monitor anomaly | P2 | [A-12](#a-12--token_minted) |

---

### A-1 — `HighRpcLatency`

**Meaning:** the Soroban RPC endpoint is responding slowly (p95 latency above the configured threshold), which degrades the frontend and delays the keeper.

- **Acknowledge:** claim the alert; note the first-firing timestamp.
- **Diagnose:** check the Grafana RPC latency panel and the Stellar status page (https://stellarstatus.com). Run a direct health probe:
  ```bash
  curl -s -X POST "$STELLAR_RPC_URL" -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'
  ```
  Determine whether the latency is network-wide or specific to our endpoint.
- **Remediate:** if the latency is specific to our endpoint, fail over to the backup RPC endpoint and restart the frontend, notification service and keeper (see [IR-3](#ir-3--denial-of-service-against-rpc), steps 3–6). If it is network-wide, wait and monitor.
- **Escalate:** if latency remains above threshold for > 30 minutes, or users report failed transactions, escalate to the on-call lead and post a status update.

### A-2 — `HighRpcErrorRate`

**Meaning:** the RPC endpoint is returning a high rate of HTTP 5xx or JSON-RPC errors.

- **Acknowledge:** claim the alert; note the error rate and affected methods from the Grafana panel.
- **Diagnose:** inspect the notification service and keeper logs for the failing method names. Probe the endpoint directly (same `curl` as A-1) and check https://stellarstatus.com.
- **Remediate:** switch to the backup RPC endpoint and restart dependent services (see [IR-3](#ir-3--denial-of-service-against-rpc)). If errors are caused by a specific method, confirm the contract ID and network passphrase are correct in the environment.
- **Escalate:** if the error rate stays above threshold for > 15 minutes after failover, escalate as P1 and notify users.

### A-3 — `EventPollingLag`

**Meaning:** the notification service is falling behind the chain head — events (proposal created, vote cast, finalised) are not being delivered in near real time.

- **Acknowledge:** claim the alert; note the lag in ledgers/seconds.
- **Diagnose:** check the notification service logs for repeated `fetch` failures or timeouts. Confirm the service is running and pointed at the correct `STELLAR_RPC_URL` and contract ID. Check whether the lag correlates with an RPC incident (A-1/A-2).
- **Remediate:** restart the notification service; if the lag is caused by RPC degradation, fail over the endpoint first. If the service is stuck on a bad cursor, restart it so it resumes polling from the correct ledger.
- **Escalate:** if lag exceeds the SLA window or events are being dropped, escalate to the on-call lead and document the missed ledger range.

### A-4 — `RpcTargetDown`

**Meaning:** the RPC endpoint is completely unreachable (scrape target down). This is a P0 — the frontend cannot read state and the keeper cannot finalise.

- **Acknowledge:** claim the alert immediately; this is P0.
- **Diagnose:** confirm with a direct probe (A-1 `curl`). Check https://stellarstatus.com for a network-wide outage. Check whether the failure is DNS, TLS, or the endpoint itself.
- **Remediate:** fail over to the backup RPC endpoint immediately and restart the frontend, notification service and keeper (see [IR-3](#ir-3--denial-of-service-against-rpc)). If no backup is configured, stand up a self-hosted RPC node or use the public endpoint for the network.
- **Escalate:** escalate to the on-call lead and security lead immediately (P0, 1-hour first-response SLA). Notify users if the outage exceeds 15 minutes.

### A-5 — `NoProposalsFinalised`

**Meaning:** proposals that should have been finalised have not been — the keeper is not calling `finalise`, or the calls are failing.

- **Acknowledge:** claim the alert; note which proposals are overdue.
- **Diagnose:** check the keeper service logs for errors. Query the overdue proposal to confirm its status and end time:
  ```bash
  stellar contract invoke --id "$GOVERNANCE_CONTRACT_ID" \
    --rpc-url "$STELLAR_RPC_URL" --network-passphrase "$NETWORK_PASSPHRASE" \
    -- get_proposal --proposal_id <ID>
  ```
  Check whether the keeper is running, has the right key, and can reach the RPC.
- **Remediate:** restart the keeper service. If the keeper is down or misconfigured, run the finalisation manually (see [Scenario C](#scenario-c--keeper-missed-finalisations)). If the contract is paused, unpause it first.
- **Escalate:** if proposals remain unfinalised after a manual finalisation attempt, escalate to the on-call lead — vote outcomes are being delayed for users.

### A-6 — `HighFaucetErrorRate`

**Meaning:** the testnet faucet is returning a high rate of errors — usually because its database or storage is full.

- **Acknowledge:** claim the alert; note the error rate and error type from the faucet logs.
- **Diagnose:** inspect the faucet service logs and check disk/database usage (see [Scenario B](#scenario-b--faucet-db-full)).
- **Remediate:** free space / prune the faucet database, then restart the faucet service. If the faucet is rate-limited upstream, confirm the upstream quota.
- **Escalate:** if the faucet cannot be restored within the SLA window, escalate to the on-call lead and post a notice that testnet tokens are temporarily unavailable.

### A-7 — `SUSPICIOUS_ADMIN_CHANGES`

**Meaning:** the monitor detected an admin change (`transfer_admin`, `accept_admin`, or similar) that was not expected.

- **Acknowledge:** claim the alert immediately; treat as P0 until proven benign.
- **Diagnose:** identify the transaction and signer from the event stream:
  ```bash
  stellar events --network mainnet --contract-id "$GOVERNANCE_CONTRACT_ID" \
    --start-ledger <RECENT_LEDGER>
  ```
  Confirm with the team whether the change was planned (e.g. a scheduled key rotation).
- **Remediate:** if the change was **not** authorised, follow [IR-1 — Admin Key Compromise](#ir-1--admin-key-compromise) immediately, starting with pausing the contract.
- **Escalate:** escalate to the security lead immediately (P0). Do not unpause until the new admin is verified.

### A-8 — `LARGE_TOKEN_TRANSFER`

**Meaning:** the monitor detected an unusually large token transfer.

- **Acknowledge:** claim the alert; note the amount, sender and recipient.
- **Diagnose:** confirm the transfer on-chain via the event stream and check whether it corresponds to a known treasury or distribution operation.
- **Remediate:** if the transfer is unexpected, pause the contract as a precaution and preserve state. If it is expected (e.g. a scheduled distribution), annotate the alert and close it.
- **Escalate:** if the transfer is unexplained, escalate to the security lead as P1 (P0 if funds appear to be draining).

### A-9 — `RAPID_VOTE_BURST`

**Meaning:** an abnormal burst of votes was cast in a short window — possible sybil or scripted voting.

- **Acknowledge:** claim the alert; note the proposal ID and vote count.
- **Diagnose:** inspect the voters and vote weights in the event stream. Check whether the burst comes from a single address or a cluster, and whether it is within normal governance activity.
- **Remediate:** if the burst looks malicious, pause the contract and preserve the vote records. Do **not** cancel the proposal until the security lead has reviewed it.
- **Escalate:** escalate to the security lead as P1 if manipulation is suspected.

### A-10 — `PROPOSAL_CANCELLED`

**Meaning:** a proposal was cancelled — either by the admin or by the proposer.

- **Acknowledge:** claim the alert; note the proposal ID and canceller.
- **Diagnose:** confirm the canceller address and whether the cancellation was expected (e.g. a proposer withdrawing their own proposal).
- **Remediate:** if the cancellation was unauthorised, treat as an admin compromise and follow [IR-1](#ir-1--admin-key-compromise). Otherwise, notify the proposer and close the alert.
- **Escalate:** escalate to the on-call lead if the cancellation was not expected; escalate to the security lead if it appears malicious.

### A-11 — `CONTRACT_PAUSED`

**Meaning:** the governance contract was paused.

- **Acknowledge:** claim the alert; note who paused it and when.
- **Diagnose:** confirm the pauser address and whether the pause was planned (e.g. a deployment or upgrade, see [Section 5](#5-deploy-a-new-contract-version)).
- **Remediate:** if the pause was planned, no action is needed — unpause when the deployment completes. If the pause was **not** planned, treat it as a potential admin compromise and follow [IR-1](#ir-1--admin-key-compromise).
- **Escalate:** escalate to the security lead if the pause was unexpected.

### A-12 — `TOKEN_MINTED`

**Meaning:** new governance tokens were minted.

- **Acknowledge:** claim the alert; note the amount and recipient.
- **Diagnose:** confirm whether the mint corresponds to a known distribution or treasury operation.
- **Remediate:** if the mint is unexpected, pause the contract and preserve state. If expected, annotate and close the alert.
- **Escalate:** escalate to the security lead if the mint is unexplained — unexpected supply changes can alter vote outcomes.

---

### Scenario A — RPC down

Use this when `RpcTargetDown`, `HighRpcErrorRate` or `HighRpcLatency` fires, or when users report that proposals will not load.

1. **Confirm** the outage with a direct probe:
   ```bash
   curl -s -X POST "$STELLAR_RPC_URL" -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'
   ```
2. **Check** https://stellarstatus.com for a network-wide incident.
3. **Fail over** to the backup endpoint by updating `STELLAR_RPC_URL` and `VITE_STELLAR_RPC_URL` in the deployment environment.
4. **Restart** the frontend, notification service and keeper so they pick up the new endpoint:
   ```bash
   docker compose restart notification keeper
   ```
5. **Verify** proposals load and the keeper resumes finalising.
6. **Notify** users if the outage lasted more than 15 minutes.
7. **Document** start/end time, root cause and the endpoint used in a GitHub issue or postmortem.

Full procedure: [IR-3 — Denial of Service Against RPC](#ir-3--denial-of-service-against-rpc).

### Scenario B — Faucet DB full

Use this when `HighFaucetErrorRate` fires or the faucet stops dispensing testnet tokens.

1. **Confirm** the cause by checking the faucet logs and disk/database usage on the faucet host:
   ```bash
   df -h
   # and, for a SQLite-backed faucet, check the database file size
   ls -lh <faucet-db-path>
   ```
2. **Stop** the faucet service to prevent further writes:
   ```bash
   docker compose stop faucet
   ```
3. **Free space** — prune old request records (keep at least the last 7 days for abuse investigation) or expand the volume. Take a backup of the database file before pruning.
4. **Restart** the faucet and confirm it dispenses a test token successfully.
5. **Verify** the `HighFaucetErrorRate` alert clears in Grafana.
6. **Escalate** to the on-call lead if the database cannot be pruned safely or the volume cannot be expanded; post a notice that testnet tokens are temporarily unavailable.

### Scenario C — Keeper missed finalisations

Use this when `NoProposalsFinalised` fires or a proposal remains `Active` past its end time.

1. **Identify** the overdue proposals and confirm their status:
   ```bash
   stellar contract invoke --id "$GOVERNANCE_CONTRACT_ID" \
     --rpc-url "$STELLAR_RPC_URL" --network-passphrase "$NETWORK_PASSPHRASE" \
     -- get_proposal --proposal_id <ID>
   ```
2. **Check** the keeper service is running and its logs show no repeated errors:
   ```bash
   docker compose logs --tail=200 keeper
   ```
3. **Restart** the keeper:
   ```bash
   docker compose restart keeper
   ```
4. **Finalise manually** if the keeper does not catch up within a few minutes (admin or keeper key):
   ```bash
   stellar contract invoke \
     --id "$GOVERNANCE_CONTRACT_ID" \
     --source "$STELLAR_SECRET_KEY" \
     --rpc-url "$STELLAR_RPC_URL" \
     --network-passphrase "$NETWORK_PASSPHRASE" \
     -- finalise \
     --proposal_id <ID>
   ```
5. **Verify** the proposal status is now `Finalised` (or `Executed`) and the `NoProposalsFinalised` alert clears.
6. **Escalate** to the on-call lead if manual finalisation fails — check whether the contract is paused ([Section 1](#1-pause-the-contract)) or the RPC is degraded (Scenario A).

---

### On-Call Quick Reference

| Alert / scenario | First action | Section |
|------------------|-------------|---------|
| `RpcTargetDown` / RPC down | Fail over to backup RPC | [Scenario A](#scenario-a--rpc-down) |
| `HighRpcLatency` / `HighRpcErrorRate` | Probe endpoint, check status page | [A-1](#a-1--highrpclatency), [A-2](#a-2--highrpcerrorrate) |
| `EventPollingLag` | Restart notification service | [A-3](#a-3--eventpollinglag) |
| `NoProposalsFinalised` / keeper missed finalisations | Restart keeper, finalise manually | [Scenario C](#scenario-c--keeper-missed-finalisations) |
| `HighFaucetErrorRate` / faucet DB full | Prune faucet DB, restart faucet | [Scenario B](#scenario-b--faucet-db-full) |
| `SUSPICIOUS_ADMIN_CHANGES` | Pause contract, follow IR-1 | [A-7](#a-7--suspicious_admin_changes) |
| `LARGE_TOKEN_TRANSFER` / `TOKEN_MINTED` | Verify on-chain, pause if unexpected | [A-8](#a-8--large_token_transfer), [A-12](#a-12--token_minted) |
| `RAPID_VOTE_BURST` | Inspect voters, pause if malicious | [A-9](#a-9--rapid_vote_burst) |
| `PROPOSAL_CANCELLED` | Confirm canceller | [A-10](#a-10--proposal_cancelled) |
| `CONTRACT_PAUSED` | Confirm pauser and intent | [A-11](#a-11--contract_paused) |

See also: [docs/monitoring.md](./monitoring.md) | [monitoring/alerts.yml](../monitoring/alerts.yml)

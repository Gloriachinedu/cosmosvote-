# Keeper Service Architecture

The keeper service is an automated bot that ensures expired proposals are finalized promptly without manual intervention.

## Problem Statement

Before the keeper service, expired proposals remained stuck in `Active` state until someone manually ran `scripts/finalise-expired-proposals.sh`. This created operational overhead and delayed proposal outcomes.

## Solution

The keeper service:
1. Polls the governance contract every 10 minutes
2. Identifies proposals where `end_time < now` and `state == Active`
3. Submits `finalise()` transactions for each expired proposal
4. Logs all attempts and alerts on failures

## Architecture

```mermaid
graph LR
    A[GitHub Actions<br/>Every 10 min] --> B[Keeper Service]
    B --> C[Query Soroban RPC]
    C --> D[Governance Contract]
    D --> C
    C --> B
    B --> E[Submit finalise TX]
    E --> D
    B --> F[Alert Service]
    F --> G[Slack/Discord]
```

## Components

### 1. Keeper Service (`keeper-service/`)

TypeScript service that:
- Loads configuration from environment variables
- Calls the contract's `ping` health check before each poll, skipping it if the contract is paused, uninitialized or unreachable
- Polls for expired proposals
- Submits finalization transactions
- Handles errors and retries

### 2. Alert Service

Sends notifications when finalization fails:
- Slack webhook
- Discord webhook
- Email (optional)

### 3. GitHub Actions Workflow

Scheduled workflow (`.github/workflows/keeper-service.yml`):
- Runs every 10 minutes via cron schedule
- Can be triggered manually via `workflow_dispatch`
- Uploads logs as artifacts

## Deployment Options

### Option 1: GitHub Actions (Recommended)

**Pros:**
- No infrastructure to manage
- Free for public repositories
- Built-in logging and monitoring
- Secrets management via GitHub Secrets

**Cons:**
- 10-minute minimum interval (cron limitation)
- Must complete within 6 hours (GitHub Actions limit)

**Setup:**
1. Add secrets to GitHub repository settings:
   - `SOROBAN_RPC_URL`
   - `GOVERNANCE_CONTRACT_ID`
   - `KEEPER_SECRET_KEY`
   - `SLACK_WEBHOOK_URL` (optional)
   - `DISCORD_WEBHOOK_URL` (optional)

2. Enable GitHub Actions workflow

### Option 2: Self-Hosted Service

**Pros:**
- Custom polling interval (< 10 minutes possible)
- Full control over execution environment
- No GitHub Actions quotas

**Cons:**
- Requires infrastructure (VM, container orchestration)
- Must manage uptime, monitoring, logging

**Setup:**
1. Deploy to server/container platform
2. Set environment variables
3. Configure process manager (systemd, PM2, etc.)
4. Set up monitoring and alerting

## Configuration

See `keeper-service/.env.example` for all configuration options.

Key settings:
- `POLL_INTERVAL_MINUTES`: How often to check (default: 10)
- `KEEPER_SECRET_KEY`: Account that signs finalization transactions (needs XLM for fees)
- Alert webhooks for failure notifications

## Monitoring

### GitHub Actions

View workflow runs:
```
https://github.com/mercyJJ/cosmosvote/actions/workflows/keeper-service.yml
```

Download logs:
```bash
gh run download <run-id> -n keeper-logs-<run-number>
```

### Self-Hosted

Monitor via:
- Process logs (stdout/stderr)
- Alert notifications (Slack/Discord)
- Stellar block explorer (search keeper account)

## Security

- The keeper account only needs enough XLM for transaction fees
- `finalise()` is a permissionless function (anyone can call it)
- The keeper cannot modify proposals or vote
- Failed transactions do not affect on-chain state

## Cost Estimation

Per finalization:
- Base fee: ~0.00001 XLM
- Soroban resource fees: varies by contract state

For 100 proposals/month:
- ~0.001 XLM (~$0.0001 USD)

## Failure Handling

The keeper service handles failures gracefully:
1. Logs error details
2. Sends alert notification
3. Continues to next proposal
4. Retries on next polling cycle

Common failure scenarios:
- Proposal already finalized (harmless)
- Insufficient XLM balance (fund keeper account)
- RPC connection issues (transient, will retry)

## Operational Runbook

> **Review note:** This runbook should be reviewed and signed off by an operator who has run the keeper service in a live environment before it is relied on during an incident.

### 1. Deployment

#### GitHub Actions (recommended)

1. Confirm the required secrets are set in repository settings (`SOROBAN_RPC_URL`, `GOVERNANCE_CONTRACT_ID`, `KEEPER_SECRET_KEY`, and optionally `SLACK_WEBHOOK_URL` / `DISCORD_WEBHOOK_URL`).
2. Ensure the keeper account has a small XLM balance for transaction fees.
3. Enable `.github/workflows/keeper-service.yml`.
4. Trigger a first run manually via `workflow_dispatch` and confirm it completes successfully.
5. Verify the scheduled cron trigger is active (runs every 10 minutes).

#### Self-hosted

1. Provision the host/container and install dependencies (`npm ci` in `keeper-service/`).
2. Set all environment variables (see `keeper-service/.env.example`), especially `POLL_INTERVAL_MINUTES` and `KEEPER_SECRET_KEY`.
3. Register the process with a process manager (systemd unit or PM2) configured to restart on failure.
4. Confirm logs are shipped to a durable location and that alert webhooks are reachable from the host.
5. Start the service and watch the first polling cycle in the logs.

### 2. Health Check Procedure

Run these checks after deployment and periodically (e.g. daily):

1. **Is it polling?** Check the latest run/log entry is within the expected interval (default 10 minutes). For GitHub Actions: `gh run list --workflow=keeper-service.yml --limit 5`. For self-hosted: inspect recent stdout/stderr timestamps.
2. **Is it finalising?** Look for successful `finalise()` submissions in the logs and confirm the transaction hash on the Stellar block explorer.
3. **Are there expired proposals still `Active`?** Query the governance contract for proposals with `end_time < now` and `state == Active`. If any exist beyond one polling cycle, treat as a failure and follow the manual finalise fallback.
4. **Is the keeper account funded?** Check the XLM balance of the keeper account is above the minimum needed for fees.
5. **Are alerts flowing?** Confirm the alert webhook is configured and a test notification is received.

### 3. Manual Finalise Fallback

If the keeper is down or has missed finalisations, finalise manually:

**Using the script:**
```bash
./scripts/finalise-expired-proposals.sh
```

**Using the Stellar CLI directly:**
```bash
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$KEEPER_SECRET_KEY" \
  --network "$NETWORK" \
  -- finalise \
  --proposal_id <PROPOSAL_ID>
```

`finalise()` is permissionless, so any funded account can call it. After manual finalisation, confirm the proposal state is no longer `Active` and note the action in the incident log.

### 4. Alert Response

When a Slack/Discord alert fires:

1. **Acknowledge the alert** and open the latest keeper logs (GitHub Actions run logs or self-hosted process logs).
2. **Identify the failure type** from the error message:
   - **Insufficient XLM balance:** Top up the keeper account with XLM, then re-run the keeper or use the manual finalise fallback for any missed proposals.
   - **RPC connection issues:** Check the Soroban RPC endpoint status; transient errors should resolve on the next polling cycle. If persistent, verify `SOROBAN_RPC_URL` and network connectivity.
   - **Proposal already finalised:** Harmless; no action required.
   - **Contract/transaction errors:** Inspect the transaction error details, confirm contract ID and network settings, and escalate if unresolved.
3. **Verify recovery:** Confirm the next polling cycle succeeds and no expired proposals remain `Active`.
4. **Record the incident:** Note the cause, actions taken, and any follow-up needed.

## Future Enhancements

- [ ] Expose Prometheus metrics endpoint
- [ ] Add Grafana dashboard
- [ ] Support multiple governance contracts
- [ ] Implement exponential backoff for retries
- [ ] Add dry-run mode for testing

## Related

- Issue #132: [Product] Implement a proposal finalization keeper bot
- `scripts/finalise-expired-proposals.sh` - Manual finalization (still available)
- `docs/runbook.md` - Operational procedures (see also the [Operational Runbook](#operational-runbook) above)

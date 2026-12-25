# Backup and Restore Guide

This guide describes best practices for preserving and recovering CosmosVote contract deployment data.

## What to Back Up

After deploying CosmosVote contracts, back up the following artifacts:

| Artifact | Location | Description |
|----------|----------|-------------|
| Contract IDs | `.env` (`GOVERNANCE_CONTRACT_ID`, `TOKEN_CONTRACT_ID`) | On-chain addresses of deployed contracts |
| WASM hashes | Deployment script output | Identifies the exact code version deployed |
| Deployer key | Secure secret storage | Account that holds admin privileges |
| Network config | `config/<env>.toml` | RPC endpoint and passphrase used at deploy time |

## Backing Up Contract Deployment Metadata

### 1. Save contract IDs immediately after deployment

After running a deploy script, contract IDs are printed to stdout. Persist them:

```bash
# Capture deploy output
bash scripts/deploy.sh 2>&1 | tee deploy-$(date +%Y%m%d).log

# Extract and store contract IDs
grep 'CONTRACT_ID' deploy-$(date +%Y%m%d).log >> .env
```

### 2. Archive the deployment log

```bash
mkdir -p backups/
cp deploy-$(date +%Y%m%d).log backups/
```

### 3. Store secrets securely

Never commit `STELLAR_SECRET_KEY` to version control. Use a secrets manager:

- **AWS Secrets Manager** / **GCP Secret Manager** for cloud deployments
- **1Password** / **Bitwarden** for team environments
- **Encrypted local file**: `gpg --symmetric .env` → store the `.env.gpg`

### 4. Version-pin WASM artifacts

```bash
# After make build, archive the compiled WASMs with the git commit SHA
tar -czf backups/wasm-$(git rev-parse --short HEAD).tar.gz \
  target/wasm32-unknown-unknown/release/*.wasm
```

## Recovery Steps

### Scenario A: Lost contract IDs

If you lose `GOVERNANCE_CONTRACT_ID` or `TOKEN_CONTRACT_ID`:

1. Check deployment logs in `backups/`.
2. Query the Stellar network for contracts deployed by your account:
   ```bash
   stellar contract history --network <env> --source-account <YOUR_PUBLIC_KEY>
   ```
3. Restore the IDs to `.env` and verify:
   ```bash
   stellar contract invoke --id <CONTRACT_ID> --network <env> -- get_admin
   ```

### Scenario B: Failed deployment (partial state)

If a deployment script fails mid-way:

1. Check which contracts were deployed from the log output.
2. If the token contract deployed but governance did not:
   ```bash
   # Re-run deploy with the existing token contract ID
   TOKEN_CONTRACT_ID=<existing_id> bash scripts/deploy.sh
   ```
3. If the governance contract initialized but is in a bad state, **do not re-initialize** — call `cancel` on any open proposals via admin, then redeploy with a new contract ID.

### Scenario C: Network incident / RPC outage

1. Switch to an alternate RPC endpoint by updating `config/<env>.toml` or `.env`:
   ```toml
   rpc_url = "https://alternate-rpc.stellar.org"
   ```
2. Verify contract state is intact:
   ```bash
   stellar contract invoke --id $GOVERNANCE_CONTRACT_ID --network testnet -- get_proposal_count
   ```
3. On-chain state is maintained by the Stellar network — no data is lost during an RPC outage.

### Scenario D: Accidental admin key loss

If the admin private key is lost and you have a multisig setup:

1. Use the multisig recovery procedure in [`docs/admin-multisig-pattern.md`](./admin-multisig-pattern.md).
2. If no multisig is configured, the contract admin is permanently locked — redeploy.

## Faucet Database (SQLite WAL Mode)

The faucet service stores its claim records in a SQLite database (`faucet.sqlite`) that runs in **WAL (Write-Ahead Logging) mode**. In WAL mode, committed transactions are first appended to a `-wal` sidecar file and only later merged back into the main database file during a *checkpoint*.

To keep the WAL from growing unboundedly across crashes or container restarts, the faucet performs a checkpoint in two situations:

| Trigger | Behaviour |
|---------|-----------|
| Graceful shutdown (SIGINT/SIGTERM) | `PRAGMA wal_checkpoint(TRUNCATE)` is executed before the process exits, flushing the WAL into the main DB file and truncating the `-wal` file to zero bytes |
| WAL grows beyond 1 000 pages | A checkpoint is triggered automatically so the WAL does not grow without bound during long-running operation |

### Persistent Storage in Docker Compose

The faucet container writes its database to a named Docker volume so that claim records survive container replacement, `docker compose down`, and image upgrades. The relevant configuration in `docker-compose.yml` is:

```yaml
services:
  faucet:
    image: cosmosvote/faucet:latest
    volumes:
      - faucet-data:/data          # named volume holding faucet.sqlite
    environment:
      - FAUCET_DB_PATH=/data/faucet.sqlite
    restart: unless-stopped

volumes:
  faucet-data:                     # managed by Docker; persists across `down`/`up`
```

Key points:

- `faucet-data` is a **named volume**, not a bind mount. It lives under `/var/lib/docker/volumes/<project>_faucet-data/_data` on the host and is **not** removed by `docker compose down` (only `docker compose down -v` deletes it — never run that in production without a backup).
- The database file inside the volume is `faucet.sqlite`, with sidecars `faucet.sqlite-wal` and `faucet.sqlite-shm` while the faucet is running.
- The volume name is prefixed with the Compose project name (by default the directory name). Use `docker volume ls` to find the exact name, or set `name: faucet-data` explicitly under `volumes:` to pin it.

### Inspecting the Volume

```bash
# Find the volume name
docker volume ls | grep faucet

# Inspect volume metadata and mountpoint
docker volume inspect <project>_faucet-data

# List files inside the volume (via a throwaway container)
docker run --rm -v <project>_faucet-data:/data alpine ls -la /data

# Check database size and integrity without stopping the faucet
docker compose exec faucet sqlite3 /data/faucet.sqlite "PRAGMA integrity_check;"
```

### Backup Procedure

#### Option A — Graceful stop (recommended)

Stopping the faucet gracefully triggers `PRAGMA wal_checkpoint(TRUNCATE)`, so the `-wal` file is emptied and the main database file is a complete, self-contained snapshot.

```bash
# 1. Stop the faucet gracefully (SIGTERM -> checkpoint -> exit)
docker compose stop faucet

# 2. Copy the database out of the volume
mkdir -p backups/
docker run --rm \
  -v <project>_faucet-data:/data:ro \
  -v "$PWD/backups:/backup" \
  alpine sh -c 'cp /data/faucet.sqlite /backup/faucet-$(date +%Y%m%d-%H%M%S).sqlite'

# 3. Verify the backup is a valid SQLite database
sqlite3 backups/faucet-*.sqlite "PRAGMA integrity_check;"

# 4. Restart the faucet
docker compose start faucet
```

#### Option B — Live backup (no downtime)

If you cannot stop the faucet, you must copy the database file **together with** its `-wal` and `-shm` sidecar files. Copying only the main file while the WAL contains unmerged transactions will produce an inconsistent or stale backup. Prefer SQLite's online backup API when available:

```bash
# Online backup using sqlite3 .backup (safe while the faucet is running)
docker compose exec faucet \
  sqlite3 /data/faucet.sqlite ".backup '/data/faucet-backup.sqlite'"
docker run --rm \
  -v <project>_faucet-data:/data:ro \
  -v "$PWD/backups:/backup" \
  alpine sh -c 'mv /data/faucet-backup.sqlite /backup/faucet-$(date +%Y%m%d-%H%M%S).sqlite'

# Fallback: raw copy of main file + WAL sidecars (must be copied together)
docker run --rm \
  -v <project>_faucet-data:/data:ro \
  -v "$PWD/backups:/backup" \
  alpine sh -c 'cp /data/faucet.sqlite /data/faucet.sqlite-wal /data/faucet.sqlite-shm /backup/ 2>/dev/null || true'
```

> **Note:** the raw-copy fallback is only consistent if no writes occur during the copy. For a busy faucet, use `.backup` or Option A.

#### Automated backup script

`scripts/backup-faucet-db.sh` automates the graceful-stop backup (Option A) with timestamped filenames, integrity verification, and retention pruning:

```bash
# Run a backup (defaults: 7 days retention, ./backups output dir)
bash scripts/backup-faucet-db.sh

# Custom output directory and retention
BACKUP_DIR=/mnt/backups RETENTION_DAYS=30 bash scripts/backup-faucet-db.sh
```

Schedule it with cron, e.g. daily at 02:00:

```cron
0 2 * * * cd /opt/cosmosvote && BACKUP_DIR=/mnt/backups bash scripts/backup-faucet-db.sh >> /var/log/faucet-backup.log 2>&1
```

### Restore Procedure

Restoring replaces the database inside the `faucet-data` volume. Always stop the faucet first so no process holds the file open.

```bash
# 1. Stop the faucet
docker compose stop faucet

# 2. (Optional) Preserve the current database before overwriting it
docker run --rm \
  -v <project>_faucet-data:/data:ro \
  -v "$PWD/backups:/backup" \
  alpine sh -c 'cp /data/faucet.sqlite /backup/pre-restore-$(date +%Y%m%d-%H%M%S).sqlite'

# 3. Copy the backup into the volume, removing stale WAL sidecars
docker run --rm \
  -v <project>_faucet-data:/data \
  -v "$PWD/backups:/backup:ro" \
  alpine sh -c '
    rm -f /data/faucet.sqlite-wal /data/faucet.sqlite-shm
    cp /backup/faucet-YYYYMMDD-HHMMSS.sqlite /data/faucet.sqlite
    chown 1000:1000 /data/faucet.sqlite 2>/dev/null || true
  '

# 4. Verify the restored database before starting the faucet
docker run --rm \
  -v <project>_faucet-data:/data:ro \
  alpine sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /data/faucet.sqlite "PRAGMA integrity_check;"'

# 5. Start the faucet
docker compose start faucet
```

If you restored a raw live copy that included `-wal`/`-shm` files, place all three files back in the same directory; SQLite will replay the WAL on the next open and checkpoint it automatically.

### Verifying a Restore

After starting the faucet, confirm the restored data is intact:

```bash
# 1. Integrity check passes ("ok")
docker compose exec faucet sqlite3 /data/faucet.sqlite "PRAGMA integrity_check;"

# 2. Row counts match the backup
docker compose exec faucet sqlite3 /data/faucet.sqlite \
  "SELECT COUNT(*) FROM claims;"

# 3. Faucet health endpoint responds
curl -fsS http://localhost:8080/health

# 4. Spot-check a known claim record from the backup
docker compose exec faucet sqlite3 /data/faucet.sqlite \
  "SELECT * FROM claims ORDER BY rowid DESC LIMIT 5;"
```

A restore is verified when `PRAGMA integrity_check` returns `ok`, the `claims` row count matches the backup, the health endpoint returns 200, and recent claim records are present.

### Migrating the Database Between Hosts

1. **On the source host**, take a graceful backup (Option A above) and copy the resulting `.sqlite` file to the destination host (e.g. `scp backups/faucet-*.sqlite user@new-host:/opt/cosmosvote/backups/`).
2. **On the destination host**, bring up the Compose stack once so Docker creates the `faucet-data` volume, then stop the faucet:
   ```bash
   docker compose up -d faucet && docker compose stop faucet
   ```
3. **Load the backup into the volume** using the restore procedure above (steps 3–5).
4. **Verify** using the verification checklist above.
5. **Decommission the source** only after verification succeeds; keep the source volume until the new host has served traffic for at least one backup cycle.

> **Tip:** if the destination uses a different Compose project name, the volume name changes (`<new-project>_faucet-data`). Pin the volume name in `docker-compose.yml` (`volumes: faucet-data: { name: faucet-data }`) if you want the same volume name across hosts.

## Recommended Tooling

| Tool | Purpose |
|------|---------|
| [Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/install-stellar-cli) | Query and interact with deployed contracts |
| [Stellar Laboratory](https://laboratory.stellar.org/) | Inspect transactions and contract state visually |
| `gpg` | Encrypt and store `.env` secrets locally |
| AWS/GCP Secrets Manager | Production secret storage |
| Git (tagged releases) | Version-pin WASM builds to commit SHAs |

## Pre-Deployment Checklist

- [ ] `.env` backed up securely
- [ ] WASM artifacts archived with git SHA
- [ ] Deployer key stored in secrets manager
- [ ] Deployment log directory exists (`mkdir -p backups/`)
- [ ] Target network RPC is reachable (`curl <rpc_url>/`)
- [ ] Faucet `faucet-data` volume is configured in `docker-compose.yml` and a recent backup exists in `backups/`
- [ ] Automated faucet backup (`scripts/backup-faucet-db.sh`) is scheduled and has been test-restored at least once

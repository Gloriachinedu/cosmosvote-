#!/usr/bin/env bash
# deploy_mainnet.sh — Deploy CosmosVote contracts to Stellar mainnet.
#
# ⚠️  WARNING: This deploys to MAINNET. Transactions are irreversible.
#
# Usage:
#   ./deploy_mainnet.sh [--dry-run] [--yes] [--expected-token-hash <sha256>] [--expected-gov-hash <sha256>]
set -euo pipefail

# ─── Logging ─────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="$ROOT_DIR/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/deploy_mainnet_$(date +%Y%m%d_%H%M%S).log"
exec > >(tee -a "$LOG_FILE") 2>&1

log() {
  local level="$1"; shift
  echo "[$(date +%Y-%m-%dT%H:%M:%S)] [$level] $*"
}

trap 'log ERROR "Script failed at line $LINENO. Check $LOG_FILE for details."' ERR

# ─── Env validation ──────────────────────────────────────────────────────────
check_required_env() {
  local missing=0
  for var in "$@"; do
    if [[ -z "${!var:-}" ]]; then
      log ERROR "Required environment variable '$var' is unset or empty"
      missing=1
    fi
  done
  [[ $missing -eq 0 ]] || exit 1
}

CHECK_ENV_ONLY=false
EXPECTED_TOKEN_HASH=""
EXPECTED_GOV_HASH=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check-env)
      CHECK_ENV_ONLY=true
      shift
      ;;
    --expected-token-hash)
      EXPECTED_TOKEN_HASH="${2:-}"
      shift 2
      ;;
    --expected-gov-hash)
      EXPECTED_GOV_HASH="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

# ─── Load environment ────────────────────────────────────────────────────────
if [[ -f "$ROOT_DIR/.env" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
fi

STELLAR_SECRET_KEY="${STELLAR_SECRET_KEY:-}"
INITIAL_TOKEN_SUPPLY="${INITIAL_TOKEN_SUPPLY:-1000000000}"
TOKEN_NAME="${TOKEN_NAME:-CosmosVote}"
TOKEN_SYMBOL="${TOKEN_SYMBOL:-VOTE}"
TOKEN_DECIMALS="${TOKEN_DECIMALS:-7}"
MIN_PROPOSAL_BALANCE="${MIN_PROPOSAL_BALANCE:-1000000}"
PROPOSAL_COOLDOWN="${PROPOSAL_COOLDOWN:-86400}"
RESTRICT_ADMIN_VOTE="${RESTRICT_ADMIN_VOTE:-true}"

PASSPHRASE="Public Global Stellar Network ; September 2015"
RPC_URL="https://soroban-mainnet.stellar.org"

check_required_env STELLAR_SECRET_KEY

if $CHECK_ENV_ONLY; then
  log INFO "All required environment variables are set."
  exit 0
fi

# ─── Backup & verification helpers ───────────────────────────────────────────
BACKUP_DIR="$ROOT_DIR/logs/backups"
mkdir -p "$BACKUP_DIR"

backup_contracts() {
  local stamp; stamp="$(date +%Y%m%d_%H%M%S)"
  local backup_file="$BACKUP_DIR/contracts_mainnet_${stamp}.env"
  {
    echo "# CosmosVote contract backup — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "# Network: mainnet"
    echo "TOKEN_CONTRACT_ID=${TOKEN_CONTRACT_ID:-}"
    echo "GOVERNANCE_CONTRACT_ID=${GOVERNANCE_CONTRACT_ID:-}"
  } > "$backup_file"
  log INFO "Pre-deployment backup saved: $backup_file"
  echo "$backup_file"
}

verify_deployment() {
  local token_id="$1" gov_id="$2"
  log INFO "Verifying token contract ($token_id)..."
  stellar contract invoke \
    --id "$token_id" \
    --source "$STELLAR_SECRET_KEY" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE" \
    -- total_supply >/dev/null \
    || { log ERROR "Token contract verification failed"; return 1; }

  log INFO "Verifying governance contract ($gov_id)..."
  stellar contract invoke \
    --id "$gov_id" \
    --source "$STELLAR_SECRET_KEY" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE" \
    -- get_proposal_count >/dev/null \
    || { log ERROR "Governance contract verification failed"; return 1; }

  log INFO "Post-deployment verification passed."
}

log WARN "╔══════════════════════════════════════════════════════════╗"
log WARN "║          CosmosVote — MAINNET DEPLOYMENT                 ║"
log WARN "╠══════════════════════════════════════════════════════════╣"
log WARN "║  ⚠️  You are about to deploy to STELLAR MAINNET          ║"
log WARN "║  This action is IRREVERSIBLE.                            ║"
log WARN "╚══════════════════════════════════════════════════════════╝"
log INFO "Parameters:"
log INFO "  Initial supply      : $INITIAL_TOKEN_SUPPLY"
log INFO "  Min proposal balance: $MIN_PROPOSAL_BALANCE"
log INFO "  Proposal cooldown   : ${PROPOSAL_COOLDOWN}s"
log INFO "  Restrict admin vote : $RESTRICT_ADMIN_VOTE"
log INFO "Log file: $LOG_FILE"

read -r -p "Type 'deploy mainnet' to confirm: " CONFIRM
if [[ "$CONFIRM" != "deploy mainnet" ]]; then
  log WARN "Deployment aborted by user."
  exit 1
fi

# ─── Pre-deployment backup ────────────────────────────────────────────────────
backup_contracts

# ─── Build ───────────────────────────────────────────────────────────────────
log INFO "Building WASM binaries..."
cd "$ROOT_DIR"
cargo build --release --target wasm32-unknown-unknown \
  || { log ERROR "cargo build failed"; exit 1; }

TOKEN_WASM="$ROOT_DIR/target/wasm32-unknown-unknown/release/cosmosvote_token.wasm"
GOV_WASM="$ROOT_DIR/target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm"

for wasm in "$TOKEN_WASM" "$GOV_WASM"; do
  [[ -f "$wasm" ]] || { log ERROR "WASM not found: $wasm"; exit 1; }
done

# ─── WASM integrity verification ─────────────────────────────────────────────
# Fail closed: refuse to deploy unless the SHA256 of each binary matches an
# expected hash (from --expected-*-hash or a sibling .sha256 checksum file).
compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    log ERROR "No SHA256 tool available (need sha256sum or shasum)"
    return 1
  fi
}

read_checksum_file() {
  local wasm="$1"
  local checksum_file="${wasm}.sha256"
  [[ -f "$checksum_file" ]] || return 1
  awk '{print $1}' "$checksum_file" | head -n 1
}

verify_wasm_hash() {
  local label="$1" wasm="$2" expected="$3"
  local actual
  actual="$(compute_sha256 "$wasm")" \
    || { log ERROR "Failed to compute SHA256 for $label ($wasm)"; return 1; }

  if [[ -z "$expected" ]]; then
    expected="$(read_checksum_file "$wasm" || true)"
  fi

  if [[ -z "$expected" ]]; then
    log ERROR "No expected SHA256 provided for $label ($wasm)."
    log ERROR "Pass --expected-${label}-hash <sha256> or provide $wasm.sha256. Refusing to deploy."
    return 1
  fi

  expected="$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')"
  actual="$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]')"

  if [[ "$actual" != "$expected" ]]; then
    log ERROR "SHA256 mismatch for $label!"
    log ERROR "  expected: $expected"
    log ERROR "  actual  : $actual"
    log ERROR "Refusing to deploy a binary that failed integrity verification."
    return 1
  fi

  log INFO "SHA256 verified for $label: $actual"
}

verify_wasm_hash token "$TOKEN_WASM" "$EXPECTED_TOKEN_HASH" \
  || { log ERROR "Token WASM integrity check failed"; exit 1; }
verify_wasm_hash gov "$GOV_WASM" "$EXPECTED_GOV_HASH" \
  || { log ERROR "Governance WASM integrity check failed"; exit 1; }

# ─── Derive admin address ────────────────────────────────────────────────────
ADMIN_ADDRESS=$(stellar keys address --secret-key "$STELLAR_SECRET_KEY" 2>/dev/null || \
  stellar keys address "$STELLAR_SECRET_KEY") \
  || { log ERROR "Failed to derive admin address from STELLAR_SECRET_KEY"; exit 1; }
log INFO "Admin: $ADMIN_ADDRESS"

# ─── Deploy token contract ───────────────────────────────────────────────────
log INFO "Deploying token contract to mainnet..."
TOKEN_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$TOKEN_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE") \
  || { log ERROR "Token contract deployment failed"; exit 1; }
log INFO "Token contract ID: $TOKEN_CONTRACT_ID"

log INFO "Initializing token contract..."
stellar contract invoke \
  --id "$TOKEN_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  -- initialize \
  --admin "$ADMIN_ADDRESS" \
  --initial_supply "$INITIAL_TOKEN_SUPPLY" \
  --name "$TOKEN_NAME" \
  --symbol "$TOKEN_SYMBOL" \
  --decimals "$TOKEN_DECIMALS" \
  || { log ERROR "Token contract initialization failed"; exit 1; }

# ─── Deploy governance contract ──────────────────────────────────────────────
log INFO "Deploying governance contract to mainnet..."
GOVERNANCE_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$GOV_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE") \
  || { log ERROR "Governance contract deployment failed"; exit 1; }
log INFO "Governance contract ID: $GOVERNANCE_CONTRACT_ID"

log INFO "Initializing governance contract..."
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  -- initialize \
  --admin "$ADMIN_ADDRESS" \
  --voting_token "$TOKEN_CONTRACT_ID" \
  --min_proposal_balance "$MIN_PROPOSAL_BALANCE" \
  --proposal_cooldown "$PROPOSAL_COOLDOWN" \
  --restrict_admin_vote "$RESTRICT_ADMIN_VOTE" \
  || { log ERROR "Governance contract initialization failed"; exit 1; }

# ─── Post-deployment verification ────────────────────────────────────────────
verify_deployment "$TOKEN_CONTRACT_ID" "$GOVERNANCE_CONTRACT_ID"

# ─── Summary ─────────────────────────────────────────────────────────────────
log INFO "=== Mainnet deployment complete ==="
log INFO "TOKEN_CONTRACT_ID=$TOKEN_CONTRACT_ID"
log INFO "GOVERNANCE_CONTRACT_ID=$GOVERNANCE_CONTRACT_ID"
log INFO "Full log saved to: $LOG_FILE"

#!/usr/bin/env bash
# deploy.sh — Deploy CosmosVote contracts to local or testnet
set -euo pipefail

# ─── Logging ─────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="$ROOT_DIR/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/deploy_$(date +%Y%m%d_%H%M%S).log"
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
BRANCH_ARG=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --check-env)
      CHECK_ENV_ONLY=true; shift ;;
    --branch)
      BRANCH_ARG="$2"; shift 2 ;;
    --branch=*)
      BRANCH_ARG="${1#*=}"; shift ;;
    *)
      shift ;;
  esac
done

# ─── Load environment ────────────────────────────────────────────────────────
# Branch-specific .env support:
# - If --branch is provided or detected from git/GITHUB_REF, and a .env.<branch>
#   file exists at the repo root, source it. This lets branches carry their
#   own environment flags without changing deployed mainnet/testnet configs.
if [[ -n "${BRANCH_ARG:-}" ]]; then
  DETECTED_BRANCH="$BRANCH_ARG"
elif [[ -n "${GITHUB_REF:-}" ]]; then
  # GITHUB_REF can be refs/heads/<branch>
  DETECTED_BRANCH="${GITHUB_REF##*/}"
else
  if git rev-parse --abbrev-ref HEAD >/dev/null 2>&1; then
    DETECTED_BRANCH=$(git rev-parse --abbrev-ref HEAD)
  else
    DETECTED_BRANCH=""
  fi
fi

if [[ -n "${DETECTED_BRANCH}" ]]; then
  BR_ENV_FILE="$ROOT_DIR/.env.${DETECTED_BRANCH}"
  if [[ -f "$BR_ENV_FILE" ]]; then
    # shellcheck disable=SC1091
    source "$BR_ENV_FILE"
    log INFO "Loaded branch-specific env: .env.${DETECTED_BRANCH}"
  fi
fi

# Fallback to default .env if present
if [[ -f "$ROOT_DIR/.env" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
fi

NETWORK="${NETWORK:-local}"
STELLAR_RPC_URL="${STELLAR_RPC_URL:-http://localhost:8000}"
STELLAR_SECRET_KEY="${STELLAR_SECRET_KEY:-}"
INITIAL_TOKEN_SUPPLY="${INITIAL_TOKEN_SUPPLY:-1000000000}"
TOKEN_NAME="${TOKEN_NAME:-CosmosVote}"
TOKEN_SYMBOL="${TOKEN_SYMBOL:-VOTE}"
TOKEN_DECIMALS="${TOKEN_DECIMALS:-7}"
MIN_PROPOSAL_BALANCE="${MIN_PROPOSAL_BALANCE:-1000000}"
PROPOSAL_COOLDOWN="${PROPOSAL_COOLDOWN:-0}"
RESTRICT_ADMIN_VOTE="${RESTRICT_ADMIN_VOTE:-false}"

check_required_env STELLAR_SECRET_KEY NETWORK

case "$NETWORK" in
  local)
    PASSPHRASE="${STELLAR_NETWORK_PASSPHRASE:-Standalone Network ; February 2021}"
    ;;
  testnet)
    PASSPHRASE="Test SDF Network ; September 2015"
    STELLAR_RPC_URL="https://soroban-testnet.stellar.org"
    ;;
  *)
    log ERROR "Unsupported network '$NETWORK'. Use deploy_mainnet.sh for mainnet deployments."
    exit 1
    ;;
esac

if $CHECK_ENV_ONLY; then
  log INFO "All required environment variables are set."
  exit 0
fi

# ─── Backup & verification helpers ───────────────────────────────────────────
BACKUP_DIR="$ROOT_DIR/logs/backups"
mkdir -p "$BACKUP_DIR"

backup_contracts() {
  local stamp; stamp="$(date +%Y%m%d_%H%M%S)"
  local backup_file="$BACKUP_DIR/contracts_${NETWORK}_${stamp}.env"
  {
    echo "# CosmosVote contract backup — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "# Network: $NETWORK"
    echo "TOKEN_CONTRACT_ID=${TOKEN_CONTRACT_ID:-}"
    echo "GOVERNANCE_CONTRACT_ID=${GOVERNANCE_CONTRACT_ID:-}"
  } > "$backup_file"
  log INFO "Pre-deployment backup saved: $backup_file"
  echo "$backup_file"
}

verify_deployment() {
  local token_id="$1" gov_id="$2" rpc="$3" passphrase="$4"
  log INFO "Verifying token contract ($token_id)..."
  stellar contract invoke \
    --id "$token_id" \
    --source "$STELLAR_SECRET_KEY" \
    --rpc-url "$rpc" \
    --network-passphrase "$passphrase" \
    -- total_supply >/dev/null \
    || { log ERROR "Token contract verification failed"; return 1; }

  log INFO "Verifying governance contract ($gov_id)..."
  stellar contract invoke \
    --id "$gov_id" \
    --source "$STELLAR_SECRET_KEY" \
    --rpc-url "$rpc" \
    --network-passphrase "$passphrase" \
    -- get_proposal_count >/dev/null \
    || { log ERROR "Governance contract verification failed"; return 1; }

  log INFO "Post-deployment verification passed."
}

log INFO "=== CosmosVote Deployment ==="
log INFO "Network : $NETWORK"
log INFO "RPC URL : $STELLAR_RPC_URL"
log INFO "Log file: $LOG_FILE"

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
# Compute SHA256 of each WASM binary and compare against an expected checksum
# supplied via environment variable or a checksum file. Abort before any
# deployment transaction is submitted if verification fails.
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

# Resolve expected checksum for a WASM file from (in priority order):
#   1. Explicit env var passed as $2
#   2. <wasm>.sha256 file (first whitespace-delimited field)
#   3. checksums.sha256 alongside the wasm or at repo root (matching basename)
resolve_expected_hash() {
  local wasm="$1" env_hash="$2" base
  base="$(basename "$wasm")"
  if [[ -n "$env_hash" ]]; then
    echo "$env_hash"
    return 0
  fi
  if [[ -f "${wasm}.sha256" ]]; then
    awk '{print $1; exit}' "${wasm}.sha256"
    return 0
  fi
  local candidate
  for candidate in "$(dirname "$wasm")/checksums.sha256" "$ROOT_DIR/checksums.sha256"; do
    if [[ -f "$candidate" ]]; then
      local found
      found=$(awk -v b="$base" '$2 == b || $2 == "*"b {print $1; exit}' "$candidate")
      if [[ -n "$found" ]]; then
        echo "$found"
        return 0
      fi
    fi
  done
  return 1
}

verify_wasm_integrity() {
  local wasm="$1" env_hash="$2" label="$3"
  local actual expected
  actual="$(compute_sha256 "$wasm")" \
    || { log ERROR "Failed to compute SHA256 for $label ($wasm)"; return 1; }
  if ! expected="$(resolve_expected_hash "$wasm" "$env_hash")" || [[ -z "$expected" ]]; then
    log ERROR "No expected SHA256 checksum found for $label ($wasm)."
    log ERROR "Provide ${env_hash:+$env_hash, }${wasm}.sha256, or checksums.sha256 before deploying."
    return 1
  fi
  expected="$(echo "$expected" | tr '[:upper:]' '[:lower:]')"
  actual="$(echo "$actual" | tr '[:upper:]' '[:lower:]')"
  if [[ "$actual" != "$expected" ]]; then
    log ERROR "Integrity check FAILED for $label"
    log ERROR "  expected: $expected"
    log ERROR "  actual  : $actual"
    return 1
  fi
  log INFO "Integrity verified for $label: $actual"
}

verify_wasm_integrity "$TOKEN_WASM" "${EXPECTED_TOKEN_HASH:-}" "token contract" \
  || { log ERROR "Aborting deployment: token WASM integrity check failed"; exit 1; }
verify_wasm_integrity "$GOV_WASM" "${EXPECTED_GOV_HASH:-}" "governance contract" \
  || { log ERROR "Aborting deployment: governance WASM integrity check failed"; exit 1; }

# ─── Derive admin address ────────────────────────────────────────────────────
ADMIN_ADDRESS=$(stellar keys address --secret-key "$STELLAR_SECRET_KEY" 2>/dev/null || \
  stellar keys address "$STELLAR_SECRET_KEY") \
  || { log ERROR "Failed to derive admin address from STELLAR_SECRET_KEY"; exit 1; }
log INFO "Admin: $ADMIN_ADDRESS"

# ─── Deploy token contract ───────────────────────────────────────────────────
log INFO "Deploying token contract..."
TOKEN_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$TOKEN_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$PASSPHRASE") \
  || { log ERROR "Token contract deployment failed"; exit 1; }
log INFO "Token contract ID: $TOKEN_CONTRACT_ID"

log INFO "Initializing token contract..."
stellar contract invoke \
  --id "$TOKEN_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  -- initialize \
  --admin "$ADMIN_ADDRESS" \
  --initial_supply "$INITIAL_TOKEN_SUPPLY" \
  --name "$TOKEN_NAME" \
  --symbol "$TOKEN_SYMBOL" \
  --decimals "$TOKEN_DECIMALS" \
  || { log ERROR "Token contract initialization failed"; exit 1; }

# ─── Deploy governance contract ──────────────────────────────────────────────
log INFO "Deploying governance contract..."
GOVERNANCE_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$GOV_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$PASSPHRASE") \
  || { log ERROR "Governance contract deployment failed"; exit 1; }
log INFO "Governance contract ID: $GOVERNANCE_CONTRACT_ID"

log INFO "Initializing governance contract..."
stellar contract invoke \
  --id "$GOVERNANCE_CONTRACT_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  -- initialize \
  --admin "$ADMIN_ADDRESS" \
  --voting_token "$TOKEN_CONTRACT_ID" \
  --min_proposal_balance "$MIN_PROPOSAL_BALANCE" \
  --proposal_cooldown "$PROPOSAL_COOLDOWN" \
  --restrict_admin_vote "$RESTRICT_ADMIN_VOTE" \
  || { log ERROR "Governance contract initialization failed"; exit 1; }

# ─── Post-deployment verification ────────────────────────────────────────────
verify_deployment "$TOKEN_CONTRACT_ID" "$GOVERNANCE_CONTRACT_ID" "$STELLAR_RPC_URL" "$PASSPHRASE"

# ─── Summary ─────────────────────────────────────────────────────────────────
log INFO "=== Deployment complete ==="
log INFO "TOKEN_CONTRACT_ID=$TOKEN_CONTRACT_ID"
log INFO "GOVERNANCE_CONTRACT_ID=$GOVERNANCE_CONTRACT_ID"
log INFO "Add these to your .env file:"
log INFO "  TOKEN_CONTRACT_ID=$TOKEN_CONTRACT_ID"
log INFO "  GOVERNANCE_CONTRACT_ID=$GOVERNANCE_CONTRACT_ID"
log INFO "Full log saved to: $LOG_FILE"

#!/usr/bin/env bash
# test_wasm.sh — Build and smoke-test WASM binaries.
set -euo pipefail

# ─── Logging ─────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="$ROOT_DIR/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/test_wasm_$(date +%Y%m%d_%H%M%S).log"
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
CHECK_SIZE_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --check-env)  CHECK_ENV_ONLY=true ;;
    --check-size) CHECK_SIZE_ONLY=true ;;
  esac
done

# No required env vars for WASM build/test; validate toolchain presence instead.
if $CHECK_ENV_ONLY; then
  command -v cargo &>/dev/null || { log ERROR "cargo is not installed or not in PATH"; exit 1; }
  rustup target list --installed 2>/dev/null | grep -q "wasm32-unknown-unknown" \
    || { log ERROR "Rust target 'wasm32-unknown-unknown' is not installed. Run: rustup target add wasm32-unknown-unknown"; exit 1; }
  log INFO "Toolchain check passed."
  exit 0
fi

# ─── WASM size regression check ──────────────────────────────────────────────
BASELINE_FILE="$ROOT_DIR/wasm_size_baseline.txt"
MAX_GROWTH_PERCENT=5

# Reads the baseline byte size for a given artifact name from the baseline file.
# Expected format: "<artifact_name> <bytes>" per line (comments with '#' allowed).
read_baseline_size() {
  local name="$1"
  [[ -f "$BASELINE_FILE" ]] || return 1
  awk -v n="$name" '
    /^[[:space:]]*#/ { next }
    NF >= 2 && $1 == n { print $2; found=1; exit }
    END { if (!found) exit 1 }
  ' "$BASELINE_FILE"
}

check_wasm_sizes() {
  local failed=0
  local found_any=0

  if [[ ! -f "$BASELINE_FILE" ]]; then
    log ERROR "Baseline file not found: $BASELINE_FILE"
    return 1
  fi

  log INFO "=== WASM size regression check (max growth: ${MAX_GROWTH_PERCENT}%) ==="
  printf '%-32s %12s %12s %12s %8s %s\n' \
    "ARTIFACT" "ACTUAL(B)" "BASELINE(B)" "ALLOWED(B)" "GROWTH" "STATUS"

  shopt -s nullglob
  local wasm_files=("$ROOT_DIR"/target/wasm32-unknown-unknown/release/cosmosvote_*.wasm)
  shopt -u nullglob

  if [[ ${#wasm_files[@]} -eq 0 ]]; then
    log ERROR "No cosmosvote_*.wasm artifacts found under target/wasm32-unknown-unknown/release/"
    return 1
  fi

  for wasm in "${wasm_files[@]}"; do
    local name actual baseline allowed growth status
    name="$(basename "$wasm")"
    actual="$(wc -c < "$wasm" | tr -d '[:space:]')"

    if ! baseline="$(read_baseline_size "$name")"; then
      log ERROR "No baseline entry for '$name' in $BASELINE_FILE"
      printf '%-32s %12s %12s %12s %8s %s\n' \
        "$name" "$actual" "N/A" "N/A" "N/A" "FAIL"
      failed=1
      continue
    fi

    allowed=$(( baseline + (baseline * MAX_GROWTH_PERCENT) / 100 ))
    if (( baseline > 0 )); then
      growth="$(awk -v a="$actual" -v b="$baseline" 'BEGIN { printf "%+.2f%%", ((a - b) / b) * 100 }')"
    else
      growth="N/A"
    fi

    if (( actual > allowed )); then
      status="FAIL"
      failed=1
      log ERROR "  ✗ $name exceeds baseline by more than ${MAX_GROWTH_PERCENT}% (actual=${actual}, allowed=${allowed})"
    else
      status="OK"
    fi

    printf '%-32s %12s %12s %12s %8s %s\n' \
      "$name" "$actual" "$baseline" "$allowed" "$growth" "$status"
    found_any=1
  done

  if [[ $found_any -eq 0 ]]; then
    log ERROR "No WASM artifacts were checked."
    return 1
  fi

  if [[ $failed -ne 0 ]]; then
    log ERROR "WASM size regression check FAILED. Update $BASELINE_FILE (requires explicit approval) if the growth is intentional."
    return 1
  fi

  log INFO "WASM size regression check passed."
  return 0
}

if $CHECK_SIZE_ONLY; then
  cd "$ROOT_DIR"
  check_wasm_sizes || exit 1
  exit 0
fi

log INFO "=== CosmosVote WASM Test ==="
log INFO "Log file: $LOG_FILE"

cd "$ROOT_DIR"

log INFO "Building WASM binaries..."
cargo build --release --target wasm32-unknown-unknown \
  || { log ERROR "cargo build failed"; exit 1; }

TOKEN_WASM="$ROOT_DIR/target/wasm32-unknown-unknown/release/cosmosvote_token.wasm"
GOV_WASM="$ROOT_DIR/target/wasm32-unknown-unknown/release/cosmosvote_governance.wasm"

log INFO "Checking WASM files exist..."
for wasm in "$TOKEN_WASM" "$GOV_WASM"; do
  if [[ -f "$wasm" ]]; then
    size=$(du -h "$wasm" | cut -f1)
    log INFO "  ✓ $(basename "$wasm") ($size)"
  else
    log ERROR "  ✗ $(basename "$wasm") NOT FOUND"
    exit 1
  fi
done

log INFO "Computing SHA256 checksums..."
CHECKSUM_FILE="$ROOT_DIR/target/wasm32-unknown-unknown/release/checksums.sha256"
: > "$CHECKSUM_FILE"
for wasm in "$TOKEN_WASM" "$GOV_WASM"; do
  if command -v sha256sum &>/dev/null; then
    checksum=$(sha256sum "$wasm" | awk '{print $1}')
  elif command -v shasum &>/dev/null; then
    checksum=$(shasum -a 256 "$wasm" | awk '{print $1}')
  else
    log ERROR "Neither sha256sum nor shasum is available"
    exit 1
  fi
  echo "$checksum  $(basename "$wasm")" >> "$CHECKSUM_FILE"
  log INFO "  ✓ $(basename "$wasm"): $checksum"
done
log INFO "Checksums written to $CHECKSUM_FILE"

log INFO "Verifying checksums against existing checksum files..."
for wasm in "$TOKEN_WASM" "$GOV_WASM"; do
  name="$(basename "$wasm")"
  existing="$ROOT_DIR/target/wasm32-unknown-unknown/release/${name}.sha256"
  if [[ -f "$existing" ]]; then
    expected=$(awk '{print $1}' "$existing")
    actual=$(grep "  $name\$" "$CHECKSUM_FILE" | awk '{print $1}')
    if [[ "$expected" != "$actual" ]]; then
      log ERROR "Checksum mismatch for $name: expected $expected, got $actual"
      exit 1
    fi
    log INFO "  ✓ $name matches existing checksum file"
  fi
done

log INFO "Inspecting WASM exports..."
if command -v stellar &>/dev/null; then
  log INFO "Token contract interface:"
  stellar contract inspect --wasm "$TOKEN_WASM" 2>/dev/null \
    || log WARN "stellar CLI inspect not available for token"
  log INFO "Governance contract interface:"
  stellar contract inspect --wasm "$GOV_WASM" 2>/dev/null \
    || log WARN "stellar CLI inspect not available for governance"
else
  log WARN "stellar CLI not found; skipping contract inspection"
fi

echo ""
echo "=== WASM test passed. ==="

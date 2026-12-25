#!/usr/bin/env bash
#
# backup_faucet_db.sh — Safe automated backup of the faucet SQLite database.
#
# The faucet stores claim records in a SQLite database (default: faucet.db).
# This script produces a consistent, timestamped, integrity-verified backup
# that can be used to restore the database after container replacement or
# to migrate it to another host.
#
# Usage:
#   scripts/backup_faucet_db.sh [options]
#
# Options:
#   -d, --db PATH         Path to the SQLite database file.
#                         Default: $FAUCET_DB_PATH or ./faucet.db
#   -o, --out DIR         Directory to write backups into.
#                         Default: $FAUCET_BACKUP_DIR or ./backups
#   -m, --mode MODE       Backup mode: "auto" (default), "live", or "stopped".
#                           live    - Faucet is running. Uses `sqlite3 .backup`
#                                     when available (safe with concurrent
#                                     writers); otherwise copies the database
#                                     together with its -wal and -shm sidecars.
#                           stopped - Faucet is stopped. Runs a WAL checkpoint
#                                     (if sqlite3 is available) and copies the
#                                     single database file.
#                           auto    - Detects whether the database is in use
#                                     (presence of -wal/-shm files or an open
#                                     handle) and picks live or stopped.
#   -k, --keep N          Number of most recent backups to retain.
#                         Default: $FAUCET_BACKUP_KEEP or 0 (keep all).
#   -h, --help            Show this help text and exit.
#
# Environment variables:
#   FAUCET_DB_PATH        Default database path.
#   FAUCET_BACKUP_DIR     Default backup directory.
#   FAUCET_BACKUP_KEEP    Default retention count (0 = keep all).
#
# Exit codes:
#   0  Backup created and verified successfully.
#   1  Usage error or missing dependency.
#   2  Database file not found.
#   3  Backup copy failed.
#   4  Backup integrity verification failed.
#
# Examples:
#   # Back up the default database into ./backups
#   scripts/backup_faucet_db.sh
#
#   # Back up a database mounted from a Docker volume while the faucet runs
#   scripts/backup_faucet_db.sh \
#     --db /var/lib/docker/volumes/faucet_data/_data/faucet.db \
#     --out /var/backups/faucet --mode live --keep 14
#
#   # Back up from inside the faucet container
#   docker compose exec faucet /app/scripts/backup_faucet_db.sh \
#     --db /data/faucet.db --out /data/backups --mode live
#
# Restore:
#   Stop the faucet, then copy the chosen backup over the database file
#   (removing any stale -wal/-shm sidecars) and start the faucet again.
#   See docs/backup-and-restore.md for the full procedure.

set -euo pipefail

DB_PATH="${FAUCET_DB_PATH:-./faucet.db}"
BACKUP_DIR="${FAUCET_BACKUP_DIR:-./backups}"
MODE="auto"
KEEP="${FAUCET_BACKUP_KEEP:-0}"

usage() {
  sed -n '2,60p' "$0" | sed 's/^# \{0,1\}//'
}

log() {
  printf '[backup_faucet_db] %s\n' "$*" >&2
}

die() {
  local code="$1"
  shift
  log "ERROR: $*"
  exit "$code"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -d|--db)
      [[ $# -ge 2 ]] || die 1 "Option $1 requires an argument"
      DB_PATH="$2"
      shift 2
      ;;
    -o|--out)
      [[ $# -ge 2 ]] || die 1 "Option $1 requires an argument"
      BACKUP_DIR="$2"
      shift 2
      ;;
    -m|--mode)
      [[ $# -ge 2 ]] || die 1 "Option $1 requires an argument"
      MODE="$2"
      shift 2
      ;;
    -k|--keep)
      [[ $# -ge 2 ]] || die 1 "Option $1 requires an argument"
      KEEP="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die 1 "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

case "$MODE" in
  auto|live|stopped) ;;
  *) die 1 "Invalid mode '$MODE' (expected auto, live, or stopped)" ;;
esac

if ! [[ "$KEEP" =~ ^[0-9]+$ ]]; then
  die 1 "Invalid --keep value '$KEEP' (expected a non-negative integer)"
fi

if [[ ! -f "$DB_PATH" ]]; then
  die 2 "Database file not found: $DB_PATH"
fi

HAVE_SQLITE3=0
if command -v sqlite3 >/dev/null 2>&1; then
  HAVE_SQLITE3=1
fi

# Detect whether the database appears to be in active use.
detect_mode() {
  local db="$1"
  if [[ -f "${db}-wal" || -f "${db}-shm" ]]; then
    echo "live"
    return
  fi
  if command -v fuser >/dev/null 2>&1 && fuser "$db" >/dev/null 2>&1; then
    echo "live"
    return
  fi
  if command -v lsof >/dev/null 2>&1 && lsof -- "$db" >/dev/null 2>&1; then
    echo "live"
    return
  fi
  echo "stopped"
}

if [[ "$MODE" == "auto" ]]; then
  MODE="$(detect_mode "$DB_PATH")"
  log "Auto-detected mode: $MODE"
fi

mkdir -p "$BACKUP_DIR" || die 3 "Unable to create backup directory: $BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE_NAME="$(basename "$DB_PATH")"
BACKUP_FILE="${BACKUP_DIR}/${BASE_NAME}.${TIMESTAMP}.bak"
TMP_FILE="${BACKUP_FILE}.tmp"

cleanup() {
  rm -f "$TMP_FILE" "${TMP_FILE}-wal" "${TMP_FILE}-shm"
}
trap cleanup EXIT

log "Backing up $DB_PATH -> $BACKUP_FILE (mode: $MODE)"

if [[ "$MODE" == "live" ]]; then
  if [[ "$HAVE_SQLITE3" -eq 1 ]]; then
    # `sqlite3 .backup` uses the online backup API and is safe while the
    # faucet is writing to the database.
    if ! sqlite3 "$DB_PATH" ".backup '${TMP_FILE}'"; then
      die 3 "sqlite3 .backup failed for $DB_PATH"
    fi
  else
    # Fallback: copy the database together with its WAL sidecars so the
    # backup is self-consistent when opened.
    log "sqlite3 not found; copying database and WAL sidecars"
    cp -p "$DB_PATH" "$TMP_FILE" || die 3 "Failed to copy $DB_PATH"
    if [[ -f "${DB_PATH}-wal" ]]; then
      cp -p "${DB_PATH}-wal" "${TMP_FILE}-wal" || die 3 "Failed to copy ${DB_PATH}-wal"
    fi
    if [[ -f "${DB_PATH}-shm" ]]; then
      cp -p "${DB_PATH}-shm" "${TMP_FILE}-shm" || die 3 "Failed to copy ${DB_PATH}-shm"
    fi
  fi
else
  # Stopped mode: checkpoint any pending WAL frames into the main database
  # file, then copy the single file.
  if [[ "$HAVE_SQLITE3" -eq 1 ]]; then
    if ! sqlite3 "$DB_PATH" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null; then
      log "WARNING: WAL checkpoint failed; continuing with file copy"
    fi
  fi
  cp -p "$DB_PATH" "$TMP_FILE" || die 3 "Failed to copy $DB_PATH"
fi

# Verify integrity of the backup before publishing it.
if [[ "$HAVE_SQLITE3" -eq 1 ]]; then
  INTEGRITY="$(sqlite3 "$TMP_FILE" "PRAGMA integrity_check;" 2>&1 || true)"
  if [[ "$INTEGRITY" != "ok" ]]; then
    die 4 "Integrity check failed for $TMP_FILE: $INTEGRITY"
  fi
  log "Integrity check passed"
else
  # Without sqlite3 we can at least confirm the file is non-empty and has
  # the SQLite header magic.
  if [[ ! -s "$TMP_FILE" ]]; then
    die 4 "Backup file is empty: $TMP_FILE"
  fi
  HEADER="$(head -c 15 "$TMP_FILE" || true)"
  if [[ "$HEADER" != "SQLite format 3" ]]; then
    die 4 "Backup file does not look like a SQLite database: $TMP_FILE"
  fi
  log "sqlite3 not found; verified SQLite header only"
fi

mv -f "$TMP_FILE" "$BACKUP_FILE" || die 3 "Failed to finalize backup file"
# Sidecars (if any) are only meaningful alongside the final file name.
if [[ -f "${TMP_FILE}-wal" ]]; then
  mv -f "${TMP_FILE}-wal" "${BACKUP_FILE}-wal" || die 3 "Failed to finalize WAL sidecar"
fi
if [[ -f "${TMP_FILE}-shm" ]]; then
  mv -f "${TMP_FILE}-shm" "${BACKUP_FILE}-shm" || die 3 "Failed to finalize SHM sidecar"
fi

log "Backup written: $BACKUP_FILE"

# Retention: keep only the N most recent backups for this database name.
if [[ "$KEEP" -gt 0 ]]; then
  mapfile -t ALL_BACKUPS < <(
    find "$BACKUP_DIR" -maxdepth 1 -type f \
      -name "${BASE_NAME}.*.bak" -printf '%T@ %p\n' 2>/dev/null \
      | sort -rn | awk '{ $1=""; sub(/^ /, ""); print }'
  )
  if [[ "${#ALL_BACKUPS[@]}" -gt "$KEEP" ]]; then
    for old in "${ALL_BACKUPS[@]:$KEEP}"; do
      log "Removing old backup: $old"
      rm -f "$old" "${old}-wal" "${old}-shm"
    done
  fi
fi

log "Done."
exit 0
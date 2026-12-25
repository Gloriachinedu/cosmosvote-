#!/usr/bin/env bash
#
# generate_changelog_draft.sh
#
# Generates a draft [Unreleased] section for CHANGELOG.md from merged pull
# requests since the last release, following the Keep a Changelog 1.0.0 format.
#
# Usage:
#   scripts/generate_changelog_draft.sh [options]
#
# Options:
#   -r, --repo OWNER/REPO   GitHub repository (default: auto-detected from git remote)
#   -t, --tag TAG           Last release tag (default: latest tag reachable from HEAD)
#   -b, --base BRANCH       Base branch to compare against (default: main)
#   -o, --output FILE       Write the draft to FILE instead of stdout
#   -h, --help              Show this help message
#
# Requirements:
#   - GitHub CLI (`gh`) authenticated (https://cli.github.com/)
#   - git
#   - jq
#
# Examples:
#   scripts/generate_changelog_draft.sh
#   scripts/generate_changelog_draft.sh --tag v1.2.0 --output draft.md
#   scripts/generate_changelog_draft.sh --repo myorg/myrepo --base develop
#
# The script maps Conventional Commit types (parsed from PR titles) to
# Keep a Changelog categories:
#   feat      -> Added
#   fix       -> Fixed
#   perf      -> Changed
#   refactor  -> Changed
#   docs      -> Changed
#   style     -> Changed
#   build     -> Changed
#   ci        -> Changed
#   chore     -> Changed
#   revert    -> Removed
#   security  -> Security
#   (other)   -> Changed
#
# Entries are formatted as: "- Description (#PR)"
#

set -euo pipefail

# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------
REPO=""
LAST_TAG=""
BASE_BRANCH="main"
OUTPUT_FILE=""

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
usage() {
  sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

die() {
  echo "Error: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command '$1' not found in PATH."
}

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    -r|--repo)
      [[ $# -ge 2 ]] || die "Option $1 requires an argument."
      REPO="$2"
      shift 2
      ;;
    -t|--tag)
      [[ $# -ge 2 ]] || die "Option $1 requires an argument."
      LAST_TAG="$2"
      shift 2
      ;;
    -b|--base)
      [[ $# -ge 2 ]] || die "Option $1 requires an argument."
      BASE_BRANCH="$2"
      shift 2
      ;;
    -o|--output)
      [[ $# -ge 2 ]] || die "Option $1 requires an argument."
      OUTPUT_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      ;;
    *)
      die "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

# ---------------------------------------------------------------------------
# Preflight checks
# ---------------------------------------------------------------------------
require_cmd gh
require_cmd git
require_cmd jq

gh auth status >/dev/null 2>&1 || die "GitHub CLI is not authenticated. Run 'gh auth login' first."

# Auto-detect repository from git remote if not provided.
if [[ -z "$REPO" ]]; then
  REPO="$(gh repo view --json nameWithOwner -q '.nameWithOwner' 2>/dev/null || true)"
  [[ -n "$REPO" ]] || die "Could not detect repository. Pass --repo OWNER/REPO."
fi

# Auto-detect last release tag if not provided.
if [[ -z "$LAST_TAG" ]]; then
  LAST_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"
fi

# ---------------------------------------------------------------------------
# Determine the date range for merged PRs
# ---------------------------------------------------------------------------
# If a last tag exists, use its commit date; otherwise fall back to 30 days ago.
if [[ -n "$LAST_TAG" ]]; then
  SINCE_DATE="$(git log -1 --format=%cI "$LAST_TAG" 2>/dev/null || true)"
  if [[ -z "$SINCE_DATE" ]]; then
    echo "Warning: tag '$LAST_TAG' not found locally; falling back to last 30 days." >&2
    SINCE_DATE="$(date -u -d '30 days ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-30d +%Y-%m-%dT%H:%M:%SZ)"
  fi
else
  echo "Warning: no release tag found; using merged PRs from the last 30 days." >&2
  SINCE_DATE="$(date -u -d '30 days ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-30d +%Y-%m-%dT%H:%M:%SZ)"
fi

# ---------------------------------------------------------------------------
# Fetch merged PRs
# ---------------------------------------------------------------------------
echo "Fetching merged PRs for $REPO since $SINCE_DATE (base: $BASE_BRANCH)..." >&2

PR_JSON="$(gh pr list \
  --repo "$REPO" \
  --state merged \
  --base "$BASE_BRANCH" \
  --limit 200 \
  --json number,title,mergedAt,author \
  --jq --arg since "$SINCE_DATE" '[.[] | select(.mergedAt >= $since)]')"

# ---------------------------------------------------------------------------
# Map Conventional Commit type -> Keep a Changelog category
# ---------------------------------------------------------------------------
map_category() {
  local title="$1"
  local type=""

  # Extract Conventional Commit type from the PR title, e.g. "feat(scope): ..."
  if [[ "$title" =~ ^([a-zA-Z]+)(\([^\)]*\))?!?:[[:space:]]*(.*)$ ]]; then
    type="$(echo "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]')"
  fi

  case "$type" in
    feat)     echo "Added" ;;
    fix)      echo "Fixed" ;;
    perf)     echo "Changed" ;;
    refactor) echo "Changed" ;;
    docs)     echo "Changed" ;;
    style)    echo "Changed" ;;
    build)    echo "Changed" ;;
    ci)       echo "Changed" ;;
    chore)    echo "Changed" ;;
    revert)   echo "Removed" ;;
    security) echo "Security" ;;
    *)        echo "Changed" ;;
  esac
}

# Strip the Conventional Commit prefix from a PR title for the changelog entry.
clean_title() {
  local title="$1"
  if [[ "$title" =~ ^[a-zA-Z]+(\([^\)]*\))?!?:[[:space:]]*(.*)$ ]]; then
    echo "${BASH_REMATCH[2]}"
  else
    echo "$title"
  fi
}

# ---------------------------------------------------------------------------
# Build the draft section
# ---------------------------------------------------------------------------
# Categories in Keep a Changelog order.
CATEGORIES=("Added" "Changed" "Deprecated" "Removed" "Fixed" "Security")

# Associative arrays to collect entries per category.
declare -A ENTRIES
for cat in "${CATEGORIES[@]}"; do
  ENTRIES["$cat"]=""
done

PR_COUNT="$(echo "$PR_JSON" | jq 'length')"

if [[ "$PR_COUNT" -eq 0 ]]; then
  echo "No merged PRs found since $SINCE_DATE." >&2
fi

# Iterate over PRs and bucket them by category.
while IFS=$'\t' read -r number title; do
  [[ -z "$number" ]] && continue
  category="$(map_category "$title")"
  description="$(clean_title "$title")"
  # Capitalize first letter of the description.
  description="$(echo "${description:0:1}" | tr '[:lower:]' '[:upper:]')${description:1}"
  entry="- ${description} (#${number})"
  if [[ -n "${ENTRIES[$category]}" ]]; then
    ENTRIES["$category"]="${ENTRIES[$category]}"$'\n'"${entry}"
  else
    ENTRIES["$category"]="${entry}"
  fi
done < <(echo "$PR_JSON" | jq -r '.[] | "\(.number)\t\(.title)"')

# Assemble the draft.
DRAFT="## [Unreleased]"
DRAFT+=$'\n'

for cat in "${CATEGORIES[@]}"; do
  if [[ -n "${ENTRIES[$cat]}" ]]; then
    DRAFT+=$'\n'"### ${cat}"$'\n'"${ENTRIES[$cat]}"$'\n'
  fi
done

# If nothing was collected, add a placeholder.
if [[ "$PR_COUNT" -eq 0 ]]; then
  DRAFT+=$'\n'"### Changed"$'\n'"- _No changes yet._"$'\n'
fi

# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------
if [[ -n "$OUTPUT_FILE" ]]; then
  printf '%s\n' "$DRAFT" > "$OUTPUT_FILE"
  echo "Draft changelog written to $OUTPUT_FILE" >&2
else
  printf '%s\n' "$DRAFT"
fi
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>
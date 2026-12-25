# Changelog

All notable changes to CosmosVote are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
Versioning follows [Semantic Versioning](https://semver.org/).

---

## Contributing to the Changelog

### When to add a changelog entry

Every PR that changes observable behaviour **must** include a changelog entry under `[Unreleased]`. Pure refactors, typo fixes, and CI-only changes may be omitted at the author's discretion.

### Entry format

Add a single line under the appropriate sub-heading inside `[Unreleased]`:

```
## [Unreleased]

### Added
- Short description of the new feature (#PR-number)

### Changed
- Short description of a behavioural change (#PR-number)

### Deprecated
- Short description of a feature deprecated but not yet removed (#PR-number)

### Removed
- Short description of something removed (#PR-number)

### Fixed
- Short description of a bug fix (#PR-number)

### Security
- Short description of a security fix (#PR-number)
```

### Categories

| Category | Use when |
|----------|----------|
| `Added` | New feature, function, endpoint, or document |
| `Changed` | Existing behaviour modified in a non-breaking way |
| `Deprecated` | Feature still available but scheduled for removal |
| `Removed` | Feature or API removed |
| `Fixed` | Bug or incorrect behaviour corrected |
| `Security` | Vulnerability patched or hardening added |

Breaking changes are recorded under `Changed` (or `Removed` when an API is dropped) and prefixed with `**BREAKING**`, including the migration path.

### Commit and PR conventions

Commits must follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add proposal delegation support
fix: prevent quorum bypass on abstain-only votes
docs: add local deployment guide
test: add edge case for zero-balance voter
chore: upgrade soroban-sdk to 22.x
```

The commit type maps directly to a changelog category:

| Commit type | Changelog category |
|-------------|-------------------|
| `feat` | Added |
| `fix` | Fixed |
| `refactor` | Changed |
| `docs` | Added (if user-visible) |
| `feat!` / `BREAKING CHANGE` footer | Changed (prefixed `**BREAKING**`) |
| `security` | Security |

### Example entries

```markdown
## [Unreleased]

### Added
- Local Soroban deployment guide at `docs/local-deployment.md` (#330)
- WASM binary size budget enforcement in CI (#315)
- Preview deployment workflow for frontend PRs (#318)

### Changed
- **BREAKING** `initialise` renamed to `initialize` — update all contract invocation scripts (#201)

### Fixed
- Double-vote guard now checked before token balance lookup (#142)

### Security
- Replaced unchecked arithmetic with `checked_add` in vote tallying (#178)
```

### Releasing a version

Releases are cut **automatically** by [`.github/workflows/release.yml`](.github/workflows/release.yml) when a PR is merged to `main` and CI passes. No manual tagging is required.

How the automated release works:

1. **Version derivation** — the next [SemVer](https://semver.org/) version is computed from the conventional commit types / PR titles merged since the last release (`feat` → minor, `fix`/`refactor`/`security` → patch, `feat!` / `BREAKING CHANGE` → major).
2. **Changelog generation** — entries under the new version heading are generated from the PR titles since the last release and prepended above `[Unreleased]`, together with the comparison link at the bottom of this file.
3. **Tag and GitHub Release** — a `vX.Y.Z` git tag and a matching GitHub Release are created automatically on the release commit.
4. **Version embedding** — the version is embedded in the WASM build metadata and exposed by the backend `/version` endpoint, so a deployed artifact can always be traced back to its release.

Because of this, contributors only need to keep `[Unreleased]` accurate; the release workflow handles renaming, tagging, and linking.

<details>
<summary>Manual release (fallback only)</summary>

If the automated workflow is unavailable, cut a release by hand:

1. Rename `[Unreleased]` to the new version with today's date:
   ```
   ## [1.1.0] - 2026-07-01
   ```
2. Add a fresh empty `[Unreleased]` section above it.
3. Add a comparison link at the bottom of the file:
   ```
   [1.1.0]: https://github.com/mercyJJ/cosmosvote/compare/v1.0.0...v1.1.0
   ```
4. Tag the release commit: `git tag v1.1.0 && git push --tags`.

</details>

---

## [Unreleased]

### Added

### Changed

### Deprecated

### Removed

### Fixed

### Security

---

## [1.0.0] - 2026-05-17

### Added

- `cosmosvote-governance` contract: proposals, voting, finalization, execution, cancellation
- `cosmosvote-token` contract: SEP-41-compatible governance token with mint/burn/transfer/allowances
- Token-weighted voting with live balance snapshots
- Three-way voting: Yes / No / Abstain
- Double-vote prevention via persistent `HasVoted` flag
- Quorum enforcement at finalization
- Admin controls: pause/unpause, update quorum, transfer admin
- Proposal cooldown and minimum balance requirements
- On-chain events for all state transitions
- Tiered storage strategy (instance / persistent / temporary)
- 40+ unit tests for governance contract
- 20+ unit tests for token contract
- Property-based tests with `proptest`
- Docker + Docker Compose development environment
- Deployment scripts for local, testnet, and mainnet
- GitHub Actions CI, CodeQL, and release workflows
- React + Vite frontend proposal browser
- Full documentation: README, ADRs, security docs, examples

[Unreleased]: https://github.com/mercyJJ/cosmosvote/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/mercyJJ/cosmosvote/compare/v0.0.0...v1.0.0

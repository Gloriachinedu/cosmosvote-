# Contributing to CosmosVote

Thank you for your interest in contributing to CosmosVote! This document explains how to get involved.

New contributors can start with the step-by-step
[First-Time Contributor Onboarding Guide](docs/ONBOARDING.md), including setup,
tests, linting, and a local proposal walkthrough.

For platform-specific local development setup — prerequisites and version
requirements, known issues, and workarounds for **macOS**, **Linux**, and
**Windows/WSL2** — see [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).
Review the notes for your platform before running `make fmt`, `make lint`,
`make test`, or `make build`.

## Code of Conduct

Be respectful, inclusive, and constructive. We follow the [Contributor Covenant](https://www.contributor-covenant.org/).

## How to Contribute

### Reporting Bugs

Open a GitHub Issue using the [bug report template](.github/ISSUE_TEMPLATE/bug_report.md). Include:
- A clear title and description
- Steps to reproduce
- Expected vs actual behavior
- Rust version and OS

### Suggesting Features

Open a GitHub Discussion or Issue tagged `enhancement` using the [feature request template](.github/ISSUE_TEMPLATE/feature_request.md). Describe the use case and proposed API.

### Writing Good Issue Reports

Well-written issues are triaged and resolved much faster. Whether you are filing a bug or a feature request, please:

- **Use a clear, specific title** — e.g. `Quorum bypassed on abstain-only votes` rather than `Bug in voting`.
- **Provide steps to reproduce** — a minimal, numbered sequence of actions that reliably triggers the problem.
- **State expected vs. actual behavior** — describe what you expected to happen and what actually happened, including any error messages or logs.
- **Include environment info** — Rust version (`rustc --version`), OS and version, contract/package version or commit SHA, and any relevant network or tooling details.
- **Attach supporting evidence** — screenshots, transaction hashes, or minimal code snippets where helpful.

The templates in [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/) prompt for all of this information automatically.

### Submitting Code

1. **Fork** the repository
2. **Clone** your fork: `git clone https://github.com/your-username/cosmosvote.git`
3. **Create a branch**: `git checkout -b feat/your-feature-name`
4. **Make your changes**
5. **Run the full check suite** (see
   [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) for platform-specific
   setup and known issues on macOS, Linux, and Windows/WSL2):
   ```bash
   make fmt
   make lint
   make test
   make build
   ```
6. **Commit** with a clear message following [Conventional Commits](https://www.conventionalcommits.org/):
   ```
   feat: add proposal delegation support
   fix: prevent quorum bypass on abstain-only votes
   docs: update lifecycle diagram
   test: add edge case for zero-balance voter
   ```
7. **Push** your branch: `git push origin feat/your-feature-name`
8. **Open a Pull Request** against `main`

## Smart Contract Development

### Adding a new contract function
- Add the public function in `contracts/<contract>/src/lib.rs`.
- Add any required storage accessors in `contracts/<contract>/src/storage.rs`.
- Add new errors to `contracts/<contract>/src/types.rs` when needed.
- Add on-chain events in `contracts/<contract>/src/events.rs` for state changes.
- Privileged functions must call `require_auth()` and validate inputs.

### Adding a new `ContractError` variant
- Every new variant added to `ContractError` in `contracts/<contract>/src/types.rs` **must** ship with a corresponding test in `contracts/<contract>/src/error_coverage_tests.rs`.
- The test must exercise the error path and assert the variant's **exact numeric code** (e.g. `assert_eq!(err, ContractError::Foo as u32)`), so that accidental changes to error discriminants are caught.
- The CI coverage gate enforces **100% error-variant coverage**: a PR that adds a `ContractError` variant without a matching test in `error_coverage_tests.rs` will fail CI and cannot be merged.
- When adding a variant, also update the coverage report/checklist so the new variant is listed as covered.
======

### Writing unit tests
- Add unit tests in `contracts/<contract>/src/test.rs`.
- Use `Env::default()` and `env.mock_all_auths()`.
- Register the contract client, initialize it, and exercise the new API.
- Test both success and failure conditions using `try_*` helpers.
- Verify state changes with `assert_eq!` and event behavior where applicable.

### Adding property tests
- Add property-based tests in `contracts/<contract>/src/prop_tests.rs`.
- Use `proptest::prelude::*` and clear invariants.
- Keep property tests focused on safety invariants such as no double-vote, supply limits, or authorization guarantees.
- Use `prop_assert!` / `prop_assert_eq!` for assertions.

### Updating events
- Add new event emission methods in `contracts/<contract>/src/events.rs`.
- Emit events for every meaningful state transition or admin action.
- Use consistent event symbols and payload ordering.

### Updating storage
- Update `InstanceKey`, `PersistentKey`, or `TempKey` enums in `contracts/<contract>/src/storage.rs`.
- Add helper getters/setters for new storage fields.
- Keep storage keys stable and avoid changing existing keys unless necessary.

## Code Review Checklist for Contract PRs
- [ ] Public contract API changes are documented
- [ ] Authorization is enforced on privileged entry points
- [ ] Input validation is implemented for all new functions
- [ ] State updates are covered by unit tests
- [ ] Failure cases are covered by `try_*` tests
- [ ] Every new `ContractError` variant has a test in `error_coverage_tests.rs` asserting its exact numeric code (100% error-variant coverage)
- [ ] Any new `BREAKING CHANGE` entry in `CHANGELOG.md` has a corresponding test tagged `regression` (runnable via `cargo test regression`) added in the same PR
- [ ] Property tests are added or updated for contract invariants
- [ ] Events are emitted for relevant state changes
- [ ] Storage schema changes are tracked in storage helpers
- [ ] Documentation and README are updated if needed
- [ ] **Blocking:** No secret, token, or webhook secret comparison uses `===` / `==` / `!==` / `!=`; all such comparisons go through the shared `timingSafeCompare` helper in `backend/src/secrets.ts` (backed by `crypto.timingSafeEqual`). Flag any non-timing-safe comparison as a blocking review issue.
- [ ] `make fmt`, `make lint`, and `make test` pass
- [ ] Platform-specific setup notes in `docs/GETTING_STARTED.md` are updated if the change affects local development on macOS, Linux, or Windows/WSL2

## Code Review Checklist

Reviewers should use the [Pull Request Template](.github/pull_request_template.md)
when reviewing every PR. The template is pre-filled automatically when a PR is
opened and mirrors the checklist below. Reviewers are expected to verify each
item against the diff and leave a comment if something is missing.

### General (all PRs)

- [ ] **Tests added or updated** — new features include tests; bug fixes include a regression test
- [ ] **Documentation updated** — README, `docs/`, and inline doc comments reflect public API or behavior changes
- [ ] **No hardcoded secrets** — no keys, tokens, passwords, or private keys in code, tests, or config; read them from environment variables
- [ ] **Error handling** — fallible paths return `Result<T, ContractError>` (Rust) or handle errors explicitly (TypeScript); no `unwrap()` / `expect()` in contract code
- [ ] **CHANGELOG.md updated** under `[Unreleased]` for user-facing changes
- [ ] `make fmt`, `make lint`, and `make test` pass locally and in CI

### Frontend (`frontend/`)

- [ ] **Accessibility** — interactive elements are keyboard reachable, have accessible names/labels, and meet WCAG AA contrast; run the a11y checks in the frontend test suite
- [ ] TypeScript type-checks (`npm run type-check`) and lints (`npm run lint`) with zero warnings
- [ ] No `any`; exported functions have explicit return types
- [ ] New dependencies pass `npm run license-check`

### Contracts (`contracts/`)

- [ ] **Gas cost** — new or changed entry points avoid unnecessary storage reads/writes, loops over unbounded collections, and redundant cross-contract calls; note any gas impact in the PR description
- [ ] Authorization is enforced on privileged entry points (`require_auth()`)
- [ ] Input validation is implemented for all new functions
- [ ] Every new `ContractError` variant has a test in `error_coverage_tests.rs` asserting its exact numeric code
- [ ] Error code snapshot (`error_codes.snap`) regenerated if discriminants changed
- [ ] Property tests added or updated for contract invariants
- [ ] Events emitted for relevant state changes

### Other codebase areas

- [ ] **Backend** — API changes are documented and covered by tests
- [ ] **Keeper service** (`keeper-service/`) — job logic changes include tests and safe error handling
- [ ] **Notification service** (`notification-service/`) — delivery logic changes include tests and do not log secrets
- [ ] **Docs** (`docs/`) — links resolve and platform notes in `docs/GETTING_STARTED.md` are updated if local development is affected

## Pull Request Requirements

- [ ] All tests pass (`make test`)
- [ ] No Clippy warnings (`make lint`)
- [ ] Code is formatted (`make fmt-check`)
- [ ] New features include tests
- [ ] Bug fixes include a regression test
- [ ] Any new `BREAKING CHANGE` entry in `CHANGELOG.md` includes a corresponding `regression`-tagged test (runnable via `cargo test regression`) in the same PR
- [ ] Documentation updated if public API changed
- [ ] `docs/system-architecture.md` updated if service interactions, protocols, or data flows changed
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] PR description follows the [Pull Request Template](.github/pull_request_template.md) and the [Code Review Checklist](#code-review-checklist) above

## Changelog

`CHANGELOG.md` follows the [Keep a Changelog 1.0.0](https://keepachangelog.com/en/1.0.0/) format and adheres to [Semantic Versioning](https://semver.org/). Every user-facing change must be recorded so the changelog can be parsed programmatically and used to generate release notes.

### Adding an entry

Add your entry under the `## [Unreleased]` heading, inside the category that best describes the change. Do **not** create a new version heading — maintainers do that at release time.

```markdown
## [Unreleased]

### Added
- Proposal delegation support (#42)

### Fixed
- Prevent quorum bypass on abstain-only votes (#57)
```

### Allowed categories

Only the following Keep a Changelog categories may be used, in this order:

| Category | Use for |
|----------|---------|
| `Added` | New features, APIs, or capabilities |
| `Changed` | Changes to existing functionality or behavior |
| `Deprecated` | Features that will be removed in an upcoming release |
| `Removed` | Features removed in this release |
| `Fixed` | Bug fixes |
| `Security` | Vulnerability fixes or security-related hardening |

### Entry line format

Each entry is a single bullet line in the form:

```
- <Short imperative description> (#<PR number>)
```

- Start with `- ` (a hyphen and a single space).
- Use the imperative mood and no trailing period: "Add proposal delegation support", not "Added proposal delegation support."
- Always end the line with the PR number in parentheses: `(#123)`.
- Keep the description on one line; put longer explanations in the PR description instead.

### Mapping Conventional Commit types to categories

| Commit type | Changelog category |
|-------------|--------------------|
| `feat` | `Added` |
| `fix` | `Fixed` |
| `perf` | `Changed` |
| `refactor` | `Changed` |
| `docs` | `Changed` (only if user-facing) |
| `chore`, `ci`, `test` | Usually omitted unless user-facing |

### Validation and automation

- **CI validation:** Every PR runs a changelog lint step (`changelog-lint` or equivalent) that verifies `CHANGELOG.md` follows the Keep a Changelog structure — valid version headings, allowed category names, and well-formed entry lines with PR numbers. A malformed changelog fails CI and blocks merge.
- **Draft entry generation:** A helper script (`scripts/changelog-draft.sh`) generates a draft `[Unreleased]` entry from merged PRs since the last release, grouped into the categories above based on PR titles. Run it locally to seed your entry, then review and edit the result before committing:

  ```bash
  ./scripts/changelog-draft.sh
  ```

## Branch Protection Rules

The `main` branch is protected. Direct pushes to `main` are disabled. To merge changes into `main`, the following rules are enforced:
- **Require a pull request before merging:** All changes must be made through a PR.
- **Require approvals:** At least 1 review approval is required.
- **Require status checks to pass before merging:** CI checks (build, test, lint) must pass.
- **Do not allow bypassing the above settings:** Administrators must also follow these rules.
- **Require signed commits:** Commits on `main` and `release/*` must have a verified signature. See [Signing Commits](#signing-commits).
- **Restrict force pushes:** Force pushes to `main` are not allowed.

### Enabling Branch Protection (For Admins)
To configure these rules via GitHub repository settings:
1. Go to the repository **Settings** > **Branches**.
2. Click **Add branch protection rule**.
3. Set **Branch name pattern** to `main`.
4. Check **Require a pull request before merging**, and set **Require approvals** to 1.
5. Check **Require status checks to pass before merging** and require your CI checks.
6. Check **Do not allow bypassing the above settings**.
7. Check **Require signed commits** (after all maintainers have set up signing), and repeat for `release/*`.
8. Ensure **Allow force pushes** is unchecked.
9. Click **Create** or **Save changes**.

## Signing Commits

1. Generate a key, using an email verified on your GitHub account:
   ```bash
   gpg --full-generate-key
   ```
2. Find the key ID (the part after `rsa4096/` or `ed25519/`):
   ```bash
   gpg --list-secret-keys --keyid-format=long
   ```
3. Export the public key and add it under GitHub **Settings** > **SSH and GPG keys** > **New GPG key**:
   ```bash
   gpg --armor --export <KEY_ID>
   ```
4. Tell Git to sign every commit:
   ```bash
   git config --global user.signingkey <KEY_ID>
   git config --global commit.gpgsign true
   ```
5. Check your latest commit with `git log --show-signature -1`. It should show **Verified** on GitHub after pushing.

If signing fails with `Inappropriate ioctl for device`, run `export GPG_TTY=$(tty)`.
To sign commits already on your branch, run `git rebase --force-rebase --gpg-sign upstream/main` and force-push the branch.

## License Compliance

CosmosVote is licensed under **Apache 2.0**. Because the contract binary is compiled to WASM and distributed, every dependency (Rust crates and npm packages) must be compatible with Apache 2.0.

### License policy

- **Only permissive licenses are allowed.** See the allowlist below.
- **Copyleft licenses are blocked.** GPL-2.0, GPL-3.0, AGPL-3.0, LGPL-2.0, LGPL-2.1, LGPL-3.0, and other copyleft licenses (EUPL, SSPL, BUSL, etc.) are explicitly denied in `deny.toml` and in the frontend `license-check` script. These licenses could impose source-disclosure obligations on the distributed contract binary, so they must never be introduced.
- **Unknown or unlicensed dependencies are treated as violations.** A dependency whose license cannot be determined fails the check.
- **CI enforces this policy on every PR.** The Rust dependency graph is checked with [`cargo-deny`](https://embarkstudios.github.io/cargo-deny/) (`cargo deny check licenses`, configured in `deny.toml`), and the frontend dependency graph is checked with the `license-check` script in `frontend/package.json`. A PR that introduces a denied or unlisted license will fail CI and cannot be merged.

### Allowed licenses

| License | Rust (cargo-deny) | Frontend (license-checker) |
|---|---|---|
| Apache-2.0 | ✅ | ✅ |
| MIT | ✅ | ✅ |
| BSD-2-Clause | ✅ | ✅ |
| BSD-3-Clause | ✅ | ✅ |
| ISC | ✅ | ✅ |
| CC0-1.0 | ✅ | ✅ |
| Zlib | ✅ | — |
| Unicode-DFS-2016 / Unicode-3.0 | ✅ | — |
| Unlicense / 0BSD | — | ✅ |

### Denied licenses

GPL-2.0, GPL-3.0, AGPL-3.0, LGPL-2.0, LGPL-2.1, LGPL-3.0, EUPL-1.1, EUPL-1.2, SSPL-1.0, BUSL-1.1 — and any unknown or unlicensed dependency. These are blocked explicitly in `deny.toml` (Rust) and excluded from `--onlyAllow` in the frontend `license-check` script.

### Adding a dependency with an unlisted license

1. Verify the license is permissive and compatible with Apache 2.0 (and is **not** a copyleft license).
2. Add it to the `allow` list in `deny.toml` (Rust) or to `--onlyAllow` in the `license-check` script in `frontend/package.json`.
3. Run the checks locally (see below) to confirm there are no violations.
4. Add a note in your PR explaining the addition and why the license is compatible.

### Running checks locally

```bash
# Rust
cargo install cargo-deny --locked
cargo deny check licenses

# Frontend
cd frontend && npm ci && npm run license-check
```

## Coding Standards

- Follow existing code style and module structure
- Use `checked_add` / `checked_sub` for all arithmetic on token amounts
- All public contract functions must call `require_auth()` on the caller
- Storage keys must use the established `InstanceKey` / `PersistentKey` / `TempKey` enums
- Emit events for every state transition
- Error codes must be added to `ContractError` with a unique `u32` discriminant

## Code Style & Repository Conventions

### Rust

- Format all Rust code with `rustfmt` before committing (`make fmt`).
- No Clippy warnings are allowed; fix all warnings before opening a PR (`make lint`).
- Use `snake_case` for functions and variables, `PascalCase` for types and enums, `SCREAMING_SNAKE_CASE` for constants.
- Keep functions focused — prefer small, single-responsibility functions.
- Use `checked_add` / `checked_sub` for arithmetic on any numeric value that can overflow.
- Return `Result<T, ContractError>` from all fallible contract entry points.
- Avoid `unwrap()` / `expect()` in contract code; propagate errors with `?`.
- Document public functions with a `///` doc comment explaining purpose, parameters, and errors.

```rust
// Good
/// Returns the current proposal count.
pub fn proposal_count(env: Env) -> u64 {
    storage::get_proposal_count(&env)
}

// Bad — no doc, uses unwrap
pub fn proposal_count(env: Env) -> u64 {
    env.storage().instance().get(&InstanceKey::ProposalCount).unwrap()
}
```

### TypeScript (Frontend)

- All files must pass ESLint with zero warnings: `npm run lint` from `frontend/`.
- All files must type-check: `npm run type-check`.
- Use `camelCase` for variables and functions, `PascalCase` for types, interfaces, and React components.
- Prefer `interface` over `type` for object shapes; use `type` for unions and aliases.
- Use explicit return types on exported functions.
- Avoid `any`; use `unknown` and narrow types explicitly.
- Use `async/await` over `.then()` chains.

```typescript
// Good
export async function fetchProposalCount(): Promise<number> {
  const count = await simulateCall(config.governanceContractId, 'proposal_count');
  return Number(count);
}

// Bad — implicit any, no return type
export async function fetchProposalCount() {
  const count: any = await simulateCall(config.governanceContractId, 'proposal_count');
  return count;
}
```

### Shell Scripts

- All scripts must start with `#!/usr/bin/env bash` and `set -euo pipefail`.
- Quote all variable expansions: `"${VAR}"` not `$VAR`.
- Use `snake_case` for local variables and function names.
- Add a brief comment above each logical block explaining what it does.
- Do not hard-code secrets or keys; read them from environment variables.

```bash
#!/usr/bin/env bash
set -euo pipefail

# Deploy governance contract to the configured network
stellar contract deploy \
  --wasm "${WASM_PATH}" \
  --source "${STELLAR_SECRET_KEY}" \
  --network "${NETWORK}"
```

### Branch Naming

| Type | Pattern | Example |
|------|---------|---------|
| Feature | `feat/<short-description>` | `feat/proposal-delegation` |
| Bug fix | `fix/<short-description>` | `fix/quorum-bypass` |
| Documentation | `docs/<short-description>` | `docs/api-reference` |
| Chore / tooling | `chore/<short-description>` | `chore/update-deps` |
| Release | `release/v<version>` | `release/v1.2.0` |

- Use lowercase letters, numbers, and hyphens only — no underscores or slashes beyond the prefix.
- Keep names concise (≤ 40 characters after the prefix).

### Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <short summary>

<optional body>

<optional footer: Closes #issue>
```

Allowed types: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `perf`, `ci`.

```
# Good
feat(governance): add proposal delegation support

Allows token holders to delegate voting power to another address.

Closes #42

# Bad
updated stuff
```

- Keep the subject line ≤ 72 characters.
- Use the imperative mood: "add", "fix", "update" — not "added", "fixed", "updated".
- Reference the issue number in the footer: `Closes #<number>`.

### Pull Request Expectations

- Target `main` branch.
- Title follows the same Conventional Commits format as commit messages.
- Description must include: **What** changed, **Why**, and **How to test**.
- Link the relevant issue with `Closes #<number>` in the PR description.
- Keep PRs focused — one issue or feature per PR.
- Self-review your diff before requesting review.
- Fill out the [Pull Request Template](.github/pull_request_template.md) — it is loaded automatically when you open a PR and covers the [Code Review Checklist](#code-review-checklist).
- Ensure `make fmt`, `make lint`, and `make test` all pass locally before pushing.
- If you develop on macOS or Windows/WSL2, confirm your environment matches the
  prerequisites in [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) and note
  any platform-specific workarounds you used in the PR description.

### Lint Rules Summary

| Language | Tool | Command | Config |
|----------|------|---------|--------|
| Rust | Clippy | `make lint` | `clippy.toml` / inline `#[allow]` |
| Rust | rustfmt | `make fmt` | `rustfmt.toml` |
| TypeScript | ESLint | `npm run lint` (in `frontend/`) | `.eslintrc` |
| TypeScript | tsc | `npm run type-check` | `tsconfig.json` |

## Testing Requirements

- Unit tests go in `src/test.rs`
- Test helpers go in `src/test_helpers.rs`
- Property-based tests go in `src/prop_tests.rs`
- Use `env.mock_all_auths()` in tests
- Test both success and failure paths for every public function
- **Coverage Target:** All contributions must maintain at least **80% code coverage**. The CI will fail if coverage drops below this threshold.

### Error code snapshots

Error code integers are part of the public API — clients rely on them to interpret failures. To prevent accidental renumbering, the mapping from every `ContractError` variant to its `u32` discriminant is pinned in a snapshot file:

```
contracts/governance/test_snapshots/error_codes.snap
```

- The snapshot lists every `ContractError` variant and its `u32` discriminant.
- CI runs the snapshot test and **fails if any discriminant changes** or a variant is added/removed without updating the snapshot.
- If you intentionally add, remove, or renumber an error code, regenerate the snapshot and commit it alongside your change:

  ```bash
  cargo test -p governance error_codes_snapshot
  # or, to update all snapshots:
  UPDATE_SNAPSHOTS=1 cargo test -p governance
  ```

- Review the snapshot diff carefully before committing — an unintended change means a client could silently interpret the wrong error.
- Never edit `error_codes.snap` by hand; always regenerate it from `types.rs`.

## Security

If you discover a security vulnerability, **do not open a public issue**. See [SECURITY.md](./SECURITY.md) for responsible disclosure.

## Questions

Open a GitHub Discussion or reach out via the issue tracker.

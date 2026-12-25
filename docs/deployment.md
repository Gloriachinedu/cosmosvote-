# Deployment Scripts

| Script | Target | Notes |
|--------|--------|-------|
| `deploy_testnet.sh` | Stellar testnet | Supports `DRY_RUN=1` for CI validation |
| `deploy_mainnet.sh` | Stellar mainnet | Requires interactive confirmation; irreversible |
| `deploy.sh` | local / testnet | General-purpose; set `NETWORK=testnet` for testnet |

---

## Required Inputs

All scripts read configuration from environment variables or a `.env` file at the project root.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `STELLAR_SECRET_KEY` | Yes | — | Stellar secret key (`S...`, 56 chars) |
| `INITIAL_TOKEN_SUPPLY` | No | `1000000000` | Tokens minted to admin on init |
| `TOKEN_NAME` | No | `CosmosVote` | Human-readable token name |
| `TOKEN_SYMBOL` | No | `VOTE` | Ticker symbol |
| `TOKEN_DECIMALS` | No | `7` | Decimal places (7 is standard for Stellar) |
| `MIN_PROPOSAL_BALANCE` | No | `0` | Minimum token balance to create a proposal |
| `PROPOSAL_COOLDOWN` | No | `0` | Seconds between proposals per address |
| `RESTRICT_ADMIN_VOTE` | No | `false` | Prevent admin from voting on own proposals |

---

## Testnet Deployment

```bash
cp .env.example .env
# Edit .env — set STELLAR_SECRET_KEY at minimum

bash scripts/deploy_testnet.sh
```

### Dry Run (validates inputs without network calls)

```bash
DRY_RUN=1 bash scripts/deploy_testnet.sh
```

The dry-run mode checks:
- All required variables are present
- Numeric variables contain only digits
- `RESTRICT_ADMIN_VOTE` is `true` or `false`
- `STELLAR_SECRET_KEY` matches the Stellar secret key format

---

## Mainnet Deployment

```bash
bash scripts/deploy_mainnet.sh
```

You will be prompted to type `deploy mainnet` to confirm. Mainnet transactions are irreversible — review all parameters before running.

---

## WASM Integrity Verification

Every WASM binary deployed to Soroban is integrity-checked before the
deployment transaction is submitted. This protects against a supply-chain
attack in which a malicious binary is substituted in the build pipeline.

### How it works

1. **Build time** — the build pipeline computes a SHA256 checksum for each
   WASM binary and writes it to a `.sha256` file next to the binary.
2. **Release assets** — the checksum files are published alongside the WASM
   binaries in the release assets, so the expected hash is always available
   for verification.
3. **Deploy time** — `scripts/deploy.sh` and `scripts/deploy_mainnet.sh`
   recompute the SHA256 of each binary and compare it against the expected
   checksum. If any checksum does not match, the script aborts **before**
   submitting the deployment transaction.

### Computing checksums

```bash
# Compute the checksum for a binary
sha256sum target/wasm32-unknown-unknown/release/cosmos_vote.wasm \
  > target/wasm32-unknown-unknown/release/cosmos_vote.wasm.sha256

# Or verify against an existing checksum file
sha256sum -c target/wasm32-unknown-unknown/release/cosmos_vote.wasm.sha256
```

### Verifying before deployment

The deploy scripts verify checksums automatically. To check manually:

```bash
# Compare the computed hash with the published release asset
sha256sum target/wasm32-unknown-unknown/release/cosmos_vote.wasm
cat target/wasm32-unknown-unknown/release/cosmos_vote.wasm.sha256
```

### Passing expected hashes to mainnet deployment

For mainnet deployments, supply the expected checksums explicitly so the
script can verify them before the irreversible transaction is submitted:

```bash
WASM_SHA256=<expected-sha256> bash scripts/deploy_mainnet.sh
```

If `WASM_SHA256` is set and does not match the computed checksum of the
binary, `deploy_mainnet.sh` exits with a non-zero status and no transaction
is submitted. Always obtain the expected hash from the signed release assets,
never from an untrusted source.

---

## CI Validation

The [Deploy Script Validation](.github/workflows/deploy-validation.yml) workflow runs automatically on every PR that modifies a deploy script:

1. **ShellCheck** — static analysis for syntax and common shell bugs (`-S warning`)
2. **Testnet dry run** — executes `deploy_testnet.sh` with `DRY_RUN=1` and stub credentials
3. **Mainnet syntax check** — `bash -n deploy_mainnet.sh` (no execution, no network calls)

---

## Testnet Deployment Gate

Testnet deployments are gated on integration tests. The
[Testnet Gate](.github/workflows/testnet-gate.yml) workflow runs
`make test-integration` and **must pass before any testnet deployment is
allowed**. If the integration suite fails, the deployment is blocked and a
notification is sent to the team webhook.

### How the gate works

1. The `testnet-gate.yml` workflow runs `make test-integration` on every push
   and pull request targeting the deployment branch.
2. The workflow exposes a single required status check named
   **`testnet-gate`**.
3. Deployment jobs (and any manual `deploy_testnet.sh` run in CI) declare
   `needs: testnet-gate`, so they cannot start until the integration tests pass.
4. On failure, the workflow posts a message to the team webhook
   (`TEAM_WEBHOOK_URL` repository secret) so the team is alerted immediately.

### Enforcing the gate as a required status check

The gate is only authoritative when it is configured as a **required status
check** on the deployment branch via branch protection. Configure it once in
the repository settings:

1. Go to **Settings → Branches → Branch protection rules**.
2. Add (or edit) a rule for the deployment branch (e.g. `main`).
3. Enable **Require status checks to pass before merging**.
4. Search for and select **`testnet-gate`** as a required check.
5. Enable **Require branches to be up to date before merging** so the gate runs
   against the latest code.
6. Save the rule.

Once configured, merges to the deployment branch — and therefore testnet
deployments — are blocked until `make test-integration` passes.

### Webhook notifications

Set the `TEAM_WEBHOOK_URL` repository secret (**Settings → Secrets and
variables → Actions**) to the team webhook endpoint. When the gate fails, the
workflow sends a notification containing the failing run URL so the team can
investigate before retrying the deployment.

---

## Container Registry Cleanup Policy

CI pushes a Docker image to the container registry on every build. Without a
cleanup policy the registry accumulates thousands of old tags, consuming
storage and increasing costs.

The cleanup policy is defined as code in `infra/terraform/main.tf` as an ECR
lifecycle policy attached to the application repository:

- **Keep the last 10 tagged images** per repository — older tagged images are
  expired automatically.
- **Delete untagged images after 7 days** — dangling layers left behind by
  overwritten tags are removed.

The policy is parameterised by two Terraform variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `registry_keep_last_tags` | `10` | Number of most recent tagged images to retain per repository |
| `registry_untagged_expiry_days` | `7` | Days after which untagged images are deleted |

### Applying the policy

```bash
cd infra/terraform
terraform init
terraform plan  -var="registry_keep_last_tags=10" -var="registry_untagged_expiry_days=7"
terraform apply -var="registry_keep_last_tags=10" -var="registry_untagged_expiry_days=7"
```

Override the variables (via `-var`, `terraform.tfvars`, or `TF_VAR_*`
environment variables) if a different retention window is required. The
lifecycle policy is evaluated by the registry on a daily schedule, so expired
images are removed within 24 hours of becoming eligible.

# CosmosVote Backend

Off-chain notification service for CosmosVote. Polls Soroban/Horizon RPC for governance contract events and delivers them to a configured webhook.

## HTTP API and OpenAPI

This package runs a background worker and does not currently expose notification-service HTTP
routes. `WEBHOOK_URL` is an outbound destination for event delivery, not an API served by this
process. Consequently, there is no `/openapi.json` or `/docs` endpoint to document yet. Issue #42
requires an HTTP API and its request/response contracts to be defined before an OpenAPI
specification and Swagger UI can be generated.

### Subscription Management API

Issue #49's subscription list, update, and delete routes depend on that API foundation. The
notification service currently has no HTTP router, and its subscription records are not associated
with an authenticated caller. Its admin/viewer API keys identify shared roles, not individual
subscribers. Before exposing these routes, define how subscriptions belong to callers and enforce
that ownership for list, update, and delete; otherwise an authenticated caller could access another
subscriber's channel details or change their preferences. The API contract and OpenAPI document
should be added with that ownership model.

## Security Headers and HTTPS

All HTTP responses from the faucet API are passed through [`helmet`](https://helmetjs.github.io/), which sets the following headers:

| Header | Value |
|--------|-------|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin` |

### HTTPS-only enforcement

The service itself does not terminate TLS. It must be deployed behind a TLS-terminating
reverse proxy or load balancer (e.g. nginx, Caddy, or a cloud LB) that:

- serves the API only over `https://` and redirects or rejects plain `http://` requests,
- forwards the original scheme (e.g. `X-Forwarded-Proto: https`) so the app can detect HTTPS,
- keeps TLS certificates valid and renewed.

Because HSTS is sent with a one-year `max-age`, browsers that have seen the header will refuse
plain-HTTP connections to the host for that period. Only enable HSTS on hosts that are
permanently served over HTTPS; never expose the API directly over HTTP in production.

### Verifying headers

After deploying behind TLS, scan the public API URL with
[securityheaders.com](https://securityheaders.com) (e.g. `https://api.example.com`). The scan
should report a rating of **A or higher**. You can also check headers directly:

```bash
curl -sI https://api.example.com/api/faucet/claim | grep -Ei 'strict-transport|x-frame|x-content-type|referrer-policy'
```

## Error Tracking
=======

Errors are captured via [Sentry](https://sentry.io). Set `SENTRY_DSN` in your environment to enable. Without it, errors are written to `stderr` only.

### Alert Trigger Conditions

| Condition | Severity | Details |
|-----------|----------|---------|
| Unhandled exception | **Critical** | Captured automatically on process startup via `Sentry.init()` |
| Unhandled promise rejection | **Critical** | Captured automatically |
| Event polling failure | **Warning** | Captured on every failure; tagged `alertThresholdReached=true` when ≥ 3 consecutive failures occur |
| Webhook delivery failure | **Error** | Captured with webhook URL and event type |

### Setting Up Alerts in Sentry

1. Go to **Alerts → Create Alert Rule** in your Sentry project.
2. Create an issue alert for:
   - `alertThresholdReached = true` (poll failures) — notify on-call immediately.
   - Any `Critical` level event — page on-call immediately.
   - Any `Error` level event in `production` environment — notify team channel.

### Error Context

Every event reported to Sentry is enriched with the following scope context so issues can be
triaged without reproducing them locally:

| Context | Source | Example |
|---------|--------|---------|
| `environment` | `NODE_ENV` (`staging` / `production` / `development`) | `production` |
| `release` | Service version from `package.json` | `cosmosvote-backend@1.4.0` |
| `runtime` | Node.js version | `node 20.11.1` |
| `request_id` | `X-Request-Id` header, or a generated UUID when absent | `3f1c...` |
| `route` | Matched route pattern for errors caught in middleware | `POST /api/faucet/claim` |

Errors caught in HTTP middleware attach the request ID and route as tags (`request_id`, `route`)
and as a `request` context entry. The request ID is also echoed back in the `X-Request-Id`
response header so a user-reported error can be correlated with a Sentry event.

### PII Scrubbing Rules

Sensitive data is explicitly excluded from error context before events leave the process:

- **Never sent:** `Authorization` and `Cookie` headers, `X-Api-Key`, `X-Admin-Key`, and any
  header whose name matches `token`, `secret`, `key`, `password`, or `auth` (case-insensitive).
- **Redacted in request bodies and query strings:** fields named `address`, `email`, `token`,
  `secret`, `password`, `privateKey`, `adminSecretKey`, and `signature` are replaced with
  `[Filtered]`.
- **Never sent:** environment variables, `FAUCET_ADMIN_SECRET_KEY`, `SENTRY_DSN`, webhook URLs
  with embedded credentials, and raw Soroban transaction envelopes.
- **Sentry-side scrubbing:** configure a *Data Scrubbing* rule in the Sentry project to drop
  events containing `FAUCET_ADMIN_SECRET_KEY` or `SENTRY_DSN` values as a second line of defense.

When adding new error reporting, do not pass raw request objects, headers, or environment
variables into `captureException`/`captureMessage`; pass only the fields listed above.

## Setup

```bash
cd backend
cp .env.example .env
# Edit .env
npm install
npm run build
npm start
```

## Development

```bash
npm run dev   # run with ts-node (no build needed)
npm test      # run tests
```

## Testnet Token Faucet

The optional faucet API runs separately from the notification worker:

```bash
export FAUCET_ENABLED=true
export FAUCET_ALLOWED_ORIGIN=https://your-frontend.example
export FAUCET_TOKEN_CONTRACT_ID=<testnet-token-contract-id>
export FAUCET_ADMIN_SECRET_KEY=<testnet-admin-secret>
npm run build
npm run start:faucet
```

It exposes `POST /api/faucet/claim` with `{ "address": "G..." }`. The service signs only Soroban testnet transactions, mints `FAUCET_AMOUNT` base units, and permits one claim per wallet address every 24 hours. The SQLite database at `FAUCET_DB_PATH` must be on durable storage; losing it resets cooldown records. Keep the admin key in the deployment secret manager and fund its testnet account with XLM for transaction fees. Do not expose this service with a mainnet admin key.

For local container testing, set `FAUCET_TOKEN_CONTRACT_ID` and `FAUCET_ADMIN_SECRET_KEY`, then run `docker compose --profile faucet up --build faucet`. The compose profile mounts a persistent `faucet-data` volume. Run one faucet instance against that SQLite volume; do not scale it across hosts.

To back up the faucet SQLite database, run `scripts/backup-faucet-db.sh` (see
[`docs/backup-and-restore.md`](../docs/backup-and-restore.md) for the full backup, restore, and
migration procedure).

## TypeScript Path Aliases

The backend `tsconfig.json` defines path aliases so deep relative imports can be replaced with
stable, readable specifiers. Aliases are resolved at compile time by `tsc` and at runtime by
`tsconfig-paths` (loaded via `-r tsconfig-paths/register` in the npm scripts).

| Alias | Maps to | Example |
|-------|---------|---------|
| `@utils/*` | `src/utils/*` | `import { logger } from '@utils/logger'` |
| `@services/*` | `src/services/*` | `import { pollEvents } from '@services/poller'` |
| `@config/*` | `src/config/*` | `import { config } from '@config/index'` |
| `@middleware/*` | `src/middleware/*` | `import { requestContext } from '@middleware/requestContext'` |
| `@routes/*` | `src/routes/*` | `import { faucetRouter } from '@routes/faucet'` |
| `@types/*` | `src/types/*` | `import type { Claim } from '@types/faucet'` |
| `@/*` | `src/*` | `import { app } from '@/app'` |

### Usage guidance

- Use an alias whenever an import would otherwise traverse **3 or more directory levels**
  (e.g. replace `'../../../utils/logger'` with `'@utils/logger'`).
- Sibling and parent imports (`'./foo'`, `'../bar'`) may stay relative.
- Prefer the most specific alias (`@utils/logger`) over the catch-all `@/utils/logger`.
- Tests use the same aliases; Jest resolves them through `moduleNameMapper` in
  `jest.config.js`, so no relative-path workarounds are needed in test files.
- After adding a new top-level directory under `src/`, add a matching alias to both
  `tsconfig.json` and `jest.config.js`.

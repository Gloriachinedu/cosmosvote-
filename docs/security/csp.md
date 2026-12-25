# Content Security Policy (CSP)

CosmosVote implements a strict Content Security Policy to protect users from Cross-Site Scripting (XSS) and other injection attacks. This is especially critical as the application interacts with blockchain wallets and handles sensitive transaction data.

## Policy Overview

The enforced production policy is attached to the CloudFront distribution by Terraform. It is sent as an HTTP response header so directives such as `frame-ancestors` are enforced. Violation reports are sent to the backend `/csp-report` endpoint, which validates, rate-limits, and stores sanitized reports for operator review.

The policy is:

```
default-src 'self';
base-uri 'self';
form-action 'self';
object-src 'none';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
font-src 'self' data:;
connect-src 'self' https://soroban-testnet.stellar.org https://soroban-mainnet.stellar.org <configured-faucet-api-origin>;
frame-ancestors 'none';
upgrade-insecure-requests;
report-uri https://<environment-specific-api-origin>/csp-report;
report-to csp-endpoint;
```

The `report-to` directive references a `Report-To` response header that defines the `csp-endpoint` group:

```
Report-To: {"group":"csp-endpoint","max_age":10886400,"endpoints":[{"url":"https://<environment-specific-api-origin>/csp-report"}]}
```

`report-uri` is retained alongside `report-to` for browsers that do not yet support the Reporting API.

### Directive Breakdown

- **`default-src 'self'`**: Only allow resources from the same origin by default.
- **`script-src 'self'`**: Disallow all inline scripts and external scripts not from the same origin.
- **`style-src 'self' 'unsafe-inline'`**: Allow styles from the same origin and inline styles (required for some React components and Vite's development HMR).
- **`img-src 'self' data:`**: Allow images from the same origin and data URIs.
- **`connect-src 'self' ...`**: Limit network requests (XHR/Fetch/WebSockets) to the same origin and whitelisted Stellar RPC nodes:
    - `https://soroban-testnet.stellar.org`
    - `https://soroban-mainnet.stellar.org`
- **`frame-ancestors 'none'`**: Prevent the application from being embedded in iframes (Clickjacking protection).
- **`upgrade-insecure-requests`**: Instructs browsers to treat all of the site's insecure URLs (those over HTTP) as though they have been replaced with secure URLs (those over HTTPS).
- **`report-uri` / `report-to`**: Send CSP violation reports to the backend `/csp-report` endpoint so violations in production are captured rather than silently dropped.

## Implementation

### Development

In development, the policy is enforced by the Vite dev server via headers in `frontend/vite.config.ts`.

### Production

In production, CloudFront sends the policy using `aws_cloudfront_response_headers_policy.frontend_security`. Violation reports are POSTed to the backend `/csp-report` endpoint, which:

- **Rate limits** requests per client to prevent denial-of-service abuse of the reporting endpoint.
- **Sanitizes and stores** the violation fields (document URI, violated directive, blocked URI, source file, line number, disposition) for later analysis.
- **Exposes an operator summary** of recent violations, grouped by directive and blocked URI, through the admin dashboard.

The policy is also sent by Vite's dev server with local-only HMR allowances. No `unsafe-inline` script permission is used in either policy.

# Frontend Content Security Policy (CSP)

This document describes the CSP directives, the nonce injection approach (Issue #31), and how to configure them for development and production.

## Production

### Nonce injection (Issue #31)

`frontend/vite.config.ts` registers `cspNoncePlugin()` for production builds.
The plugin:

1. Generates a cryptographically random 16-byte base64 nonce (`crypto.randomBytes(16).toString('base64')`) once per build.
2. Injects `nonce="<value>"` onto every inline `<script>` and `<style>` tag in `dist/index.html`.
3. Embeds a `<meta name="csp-nonce" content="<value>">` tag in `<head>`.
4. Installs a runtime patch (injected into the bundle) that reads the nonce from `<meta name="csp-nonce">` and applies it to every `<style>` element injected dynamically after page load (CSS-in-JS, lazy-loaded styles, etc.). The patch wraps `document.createElement`, `Node.prototype.appendChild`/`insertBefore`, and `CSSStyleSheet` insertion so any `<style>` tag created at runtime receives the build nonce before it is attached to the DOM.

The server-side edge function (Lambda@Edge or CloudFront Function) **must** read the nonce from the `<meta name="csp-nonce">` tag and echo it into the `Content-Security-Policy` response header before serving the HTML, replacing the `{{NONCE}}` placeholder defined in `PRODUCTION_CSP_TEMPLATE` (exported from `vite.config.ts`).

#### Lambda@Edge example (Node.js)

```js
const html = response.body;
const match = html.match(/<meta name="csp-nonce" content="([^"]+)">/);
const nonce = match ? match[1] : '';
const csp = PRODUCTION_CSP_TEMPLATE.replace(/\{\{NONCE\}\}/g, nonce);
response.headers['content-security-policy'] = [{ key: 'Content-Security-Policy', value: csp }];
```

#### `unsafe-inline` removal

`'unsafe-inline'` is intentionally absent from both `script-src` and `style-src` in the production template. Inline scripts and styles without a matching nonce will be blocked.

`style-src` uses `'nonce-{{NONCE}}'` instead of `'unsafe-inline'`. Because the runtime patch (step 4 above) applies the same build nonce to dynamically injected `<style>` tags, CSS-in-JS and other runtime style injection continue to work without weakening the policy.

#### Stellar SDK Web Workers

The Stellar SDK spawns workers from `blob:` URLs. The production CSP includes `worker-src blob:` to allow this without requiring `'unsafe-inline'` in `script-src`.

### CSP violation reporting

The production policy includes both `report-uri` and `report-to` directives pointing at the backend `/csp-report` endpoint:

```
report-uri /csp-report
report-to csp-endpoint
```

`report-to` references a `Reporting-Endpoints` response header that must be emitted alongside the CSP header:

```
Reporting-Endpoints: csp-endpoint="/csp-report"
```

`report-uri` is retained for browsers that do not yet support the Reporting API. Both directives target the same backend route, so violations arrive at a single ingestion path regardless of browser.

#### Backend ingestion

The backend exposes `POST /csp-report` to receive violation reports:

- Accepts both the legacy `application/csp-report` payload (`{ "csp-report": { ... } }`) and the Reporting API `application/reports+json` array format.
- Validates and normalizes the report (document URI, violated directive, blocked URI, disposition, source file/line) before persisting.
- Logs each violation and stores it for aggregation; malformed or oversized payloads are rejected.
- The endpoint is rate-limited per client IP to prevent denial-of-service via report flooding. Requests exceeding the limit receive `429 Too Many Requests` and are not stored.

#### Operator visibility

Aggregated CSP violations are available to operators in the admin dashboard under the CSP violation summary view. The summary shows violation counts grouped by directive, blocked URI, and document URI over a selectable time window, along with the most recent individual reports for drill-down. Access is restricted to admin users.

To enable report-only mode during rollout, add the same policy (including `report-uri`/`report-to`) under the `Content-Security-Policy-Report-Only` header and collect violations before enforcing.

### Terraform

CloudFront responses receive the CSP from Terraform's response headers policy. Do not use a CSP meta tag: it cannot enforce `frame-ancestors` and is no longer present in `frontend/index.html`.

## Development (Vite)

Vite's dev server uses HMR which requires local-only `unsafe-eval` and a WebSocket connection. `frontend/vite.config.ts` configures these **only for development**:

```
script-src 'self' 'unsafe-eval'
connect-src ... ws://localhost:5173
```

`cspNoncePlugin()` is not applied in development mode.

## Verifying

- Run `vite build` and inspect `dist/index.html` — every `<script>` tag should carry a `nonce` attribute.
- Check `<meta name="csp-nonce">` is present in `<head>`.
- Open the app in a browser served with the production CSP header and verify no CSP violations appear in the console.
- Test the Stellar SDK wallet flow to confirm Web Workers load correctly under `worker-src blob:`.
- Use the `Content-Security-Policy-Report-Only` header to collect violations before enforcing.

### Verifying style nonces with report-only mode

1. Serve the production build with the policy under `Content-Security-Policy-Report-Only` (with `style-src 'nonce-{{NONCE}}'` and no `'unsafe-inline'`) and `report-uri /csp-report` / `report-to csp-endpoint` (with the matching `Reporting-Endpoints` header).
2. Exercise the app so that dynamically injected styles are created (navigate between routes, open modals, trigger lazy-loaded components).
3. Confirm the report endpoint receives **zero** `style-src` violations (check the admin dashboard CSP violation summary). Any `style-src` violation indicates a `<style>` tag that bypassed the runtime patch.
4. Once the report-only run is clean, switch to the enforcing `Content-Security-Policy` header.

### Regression test

The `frontend-csp` test suite includes a regression test covering dynamic style injection:

- It builds the app and asserts `style-src` in `PRODUCTION_CSP_TEMPLATE` contains `'nonce-{{NONCE}}'` and does not contain `'unsafe-inline'`.
- It loads `dist/index.html` in a DOM environment, injects a `<style>` element at runtime, and asserts the element carries the same nonce as `<meta name="csp-nonce">`.
- It fails if the runtime patch is removed or if any dynamically created `<style>` tag is left without a nonce.

## Subresource Integrity (SRI)

The app loads **no external CDN scripts or stylesheets**. All JavaScript, CSS, fonts, and other assets are bundled by Vite and served same-origin, so `frontend/index.html` contains no `<script src="https://...">` or `<link rel="stylesheet" href="https://...">` references to third-party origins. This is a deliberate security property: without third-party resource loads, a compromised CDN cannot inject malicious code into the page, and the CSP can keep `script-src`/`style-src` restricted to `'self'` and nonces.

If a future change requires loading an external resource, it **must**:

- Pin an `integrity` attribute containing a `sha384` hash of the exact resource contents, and
- Include `crossorigin="anonymous"` so the browser can perform the SRI check.

Example:

```html
<script src="https://cdn.example.com/lib.min.js"
        integrity="sha384-<base64-hash>"
        crossorigin="anonymous"></script>
```

CI enforces this with a check that scans `frontend/index.html` for any external `src`/`href` (absolute `http(s)://` or protocol-relative `//` URLs) and fails the build if one is present without both a `sha384` `integrity` attribute and `crossorigin="anonymous"`.

## Wallet / XSS considerations

- Ensure any dynamic text (proposal titles, descriptions) is escaped before being injected into HTML contexts.
- Prefer rendering as text nodes in React instead of using `dangerouslySetInnerHTML`.

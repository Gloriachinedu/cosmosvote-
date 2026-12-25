# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.x     | ✅ Yes    |

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Please report security issues by emailing **joymercy7879@gmail.com** with:

1. A description of the vulnerability
2. Steps to reproduce
3. Potential impact assessment
4. Any suggested mitigations

You will receive an acknowledgment within **48 hours** and a full response within **7 days**. See the [Response Timeline](#response-timeline) below for the full SLA.

### Encrypted Disclosure (PGP / Keybase)

For sensitive reports, please encrypt your message before sending it.

- **Keybase:** [https://keybase.io/cosmosvote](https://keybase.io/cosmosvote) (verify the fingerprint before use)
- **PGP public key:**

```
-----BEGIN PGP PUBLIC KEY BLOCK-----
Comment: CosmosVote Security Contact <joymercy7879@gmail.com>
Comment: Fingerprint: 0000 0000 0000 0000 0000  0000 0000 0000 0000 0000

(placeholder — replace with the published public key block)
-----END PGP PUBLIC KEY BLOCK-----
```

If you cannot use encryption, plain email to **joymercy7879@gmail.com** is still accepted.

## Response Timeline

We commit to the following service levels for all security reports:

| Stage | Target | Notes |
|-------|--------|-------|
| Acknowledgment | **48 hours** | Confirmation that the report was received and is being reviewed |
| Triage | **7 days** | Severity assessment, initial impact analysis, and a point of contact assigned |
| Patch (critical) | **90 days** | Fix developed, tested, and released for critical vulnerabilities |
| Patch (high) | **30 days** | Fix released for high-severity vulnerabilities |
| Patch (moderate/low) | **Next scheduled release** | Fix released in the next regular release cycle |

Our 90-day critical patch window is consistent with industry norms, including [Google Project Zero's 90-day disclosure policy](https://googleprojectzero.blogspot.com/2021/04/policy-and-disclosure-faq.html). If a fix cannot be completed within the window, we will communicate the reason and a revised timeline to the reporter before the deadline.

## Disclosure Policy

- We follow [responsible disclosure](https://en.wikipedia.org/wiki/Responsible_disclosure)
- We will coordinate a fix and release before public disclosure.
- Credit will be given to reporters in the release notes (unless anonymity is requested)
- We do not pursue legal action against good-faith security researchers

## Hall of Fame

We gratefully credit researchers who responsibly disclose vulnerabilities. Unless you request anonymity, your name (or handle) and the issue you reported will be listed here and in the release notes.

| Researcher | Vulnerability | Reported | Status |
|------------|---------------|----------|--------|
| _Your name here_ | _Be the first to be credited_ | — | — |

To be added to the Hall of Fame, include your preferred name/handle in your report, or tell us explicitly if you wish to remain anonymous.

## Security Properties

CosmosVote is designed with the following security guarantees:

| Property | Implementation |
|----------|---------------|
| Vote integrity | Each address votes once per proposal; weight = live balance |
| No double-voting | Persistent `HasVoted` flag checked before every vote |
| Auth enforcement | `require_auth()` on all state-changing operations |
| Arithmetic safety | `checked_add` / `checked_sub` on all token amounts |
| Initialization safety | One-time init guard; admin/token immutable after init |
| Emergency pause | Admin can pause all state-changing operations |

## Known Limitations

See [docs/security/known-issues.md](./docs/security/known-issues.md) for documented limitations and accepted risks.

## Dependency Vulnerability Scanning

All dependencies are scanned automatically on every CI run and weekly:

| Tool | Scope | Failure threshold |
|------|-------|-------------------|
| `cargo audit` | Rust crates | Any advisory |
| `npm audit` | Frontend packages | High or critical CVEs |
| Dependabot | Rust, npm, GitHub Actions | Automated PRs weekly |

### Vulnerability Response Process

1. **Detection** — `cargo audit` / `npm audit` fails CI, or Dependabot opens a PR.
2. **Triage** — maintainer assesses severity within **48 hours**.
3. **Patch** — dependency updated or workaround applied within **7 days** for high/critical, **30 days** for moderate.
4. **Release** — patched version published with a CHANGELOG entry.
5. **Disclosure** — public advisory issued after the fix is deployed.

## Audit Status

See [AUDIT.md](./AUDIT.md) for audit history and scope.

## Incident Response

For documented response procedures covering admin key compromise, critical contract bugs, and RPC denial-of-service, see the [Incident Response section](./docs/runbook.md#incident-response) of the operational runbook.

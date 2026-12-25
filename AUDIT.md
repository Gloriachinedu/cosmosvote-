# Audit Report

## Status

| Contract | Version | Auditor | Date | Status |
|----------|---------|---------|------|--------|
| cosmosvote-governance | 1.0.0 | OtterSec | 2026-05-16 | ✅ Complete |
| cosmosvote-token | 1.0.0 | OtterSec | 2026-05-16 | ✅ Complete |

**Full report:** [docs/security/audit-report.md](./docs/security/audit-report.md)

---

## Scope

The audit covers:

- `contracts/governance/src/` — all source files
- `contracts/token/src/` — all source files

Out of scope:
- Frontend code
- Deployment scripts
- Off-chain indexers

See [docs/security/audit-scope.md](./docs/security/audit-scope.md) for the full scope document.

---

## Finding Summary

| Severity | Total | Resolved | Accepted | Open |
|----------|-------|----------|----------|------|
| Critical | 0 | — | — | 0 |
| High | 2 | 2 | 0 | **0** |
| Medium | 3 | 3 | 0 | **0** |
| Low | 4 | 2 | 2 | **0** |
| Informational | 5 | 0 | 5 | **0** |

All Critical and High findings have been resolved. The contracts are cleared for mainnet deployment.

---

## Reentrancy Review — Cross-Contract Calls (#562)

**Review date:** 2026-05-16
**Reviewer:** Internal security review (OtterSec engagement follow-up)
**Contracts reviewed:** `contracts/governance/src/lib.rs`, `contracts/treasury/src/lib.rs`

### Cross-contract call sites reviewed

| Contract | Function | External call | Target | Notes |
|----------|----------|---------------|--------|-------|
| governance | `execute()` | `treasury::transfer` / `treasury::disburse` | treasury | Proposal state is finalized **before** the call |
| governance | `execute()` | token transfer (via treasury) | token | No state read after the call |
| treasury | `transfer()` | token `transfer` | token | Balance accounting updated before/after with no reentrant entry point |
| treasury | `disburse()` | token `transfer` | token | Same as above |

All cross-contract call sites in both contracts were enumerated and reviewed. No other outbound calls exist in the audited scope.

### Soroban execution model and reentrancy

Soroban's execution model differs materially from EVM:

- **No arbitrary callbacks.** Contracts cannot register fallback/receive hooks that are invoked implicitly during a token or value transfer. A cross-contract call only executes the specific function the caller invokes; there is no implicit re-entry into the calling contract.
- **Explicit, typed invocations.** Every cross-contract call is an explicit `env.invoke_contract::<T>(...)` with a known target and function. Re-entry can only occur if the callee explicitly calls back into the caller.
- **No shared mutable global state.** Each contract's storage is isolated; a callee cannot mutate the caller's storage except by calling back into a caller function that does so.
- **Atomic rollback.** If any invocation in the call tree traps, the entire transaction (including all state changes and sub-invocations) is rolled back, so partial state from a reentrant path cannot persist.

**Conclusion:** Classic EVM-style reentrancy (implicit callback during a value transfer) is **not possible** on Soroban. Reentrancy could only occur through an *explicit* callback from a callee into a caller function. Neither the treasury nor the token contract makes any callback into governance, so no reentrant path exists in the current call graph.

### Guards applied (defense in depth)

Even though the execution model prevents implicit reentrancy, the following state-before-call ordering is enforced as defense in depth:

- **`governance::execute()`** — the proposal is marked `Executed` (state written) **before** the cross-contract call to the treasury. Any reentrant entry into `execute()` for the same proposal would observe the already-executed state and be rejected.
- **`treasury::transfer()` / `disburse()`** — accounting state is updated before the outbound token transfer, so a reentrant call cannot double-spend against stale balances.

These orderings are covered by the cross-contract test suite (see below).

### Tests

Cross-contract behavior and reentrancy-safety ordering are exercised by:

- `contracts/governance/src/test.rs` — cross-contract execution tests verifying proposal state is finalized before the treasury call and that a second `execute()` on the same proposal fails.
- `contracts/treasury/src/test.rs` — tests verifying balance accounting is consistent across token transfers and that repeated/duplicate disbursements are rejected.

### Residual risk

None identified. No open findings from this review.

---

## Auditor

**Firm:** OtterSec  
**Engagement period:** 2026-04-14 — 2026-05-09  
**Report date:** 2026-05-16  
**Contact:** security@cosmosvote.dev
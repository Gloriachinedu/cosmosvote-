# ADR-009: Separate Treasury Contract

**Status:** Accepted  
**Date:** 2026-12-24  
**Issue:** [#620](https://github.com/mercyJJ/cosmosvote/issues/620)

This record documents an existing design after the fact. The reasoning is drawn from the
contract code rather than from notes made at the time.

## Context

A passed proposal may pay out DAO funds. Something on-chain has to hold those funds and
release them only when governance says so. The governance contract already handles
proposals, voting, and administration, and it can be upgraded by its admin.

## Decision

Funds are held by a separate contract, `contracts/treasury`. It stores one governance
address, set once at initialization, and `disburse` requires that address's authorization.
The governance contract stores an optional treasury address and calls `disburse` from
`execute()` when a passed proposal carries a treasury action.

The treasury has no admin, no upgrade function, and no way to change its governance address.

## Alternatives Considered

| Option | Reason rejected |
|--------|----------------|
| Treasury embedded in governance | Puts custody and voting logic in one contract, so a voting bug or upgrade directly affects the code holding the funds. DAOs that hold no funds would carry the extra code. |
| Multi-sig wallet | Signers could pay out without a vote, or refuse to pay after one. The vote would be advisory. A multi-sig is still suitable as the governance admin; see [admin-multisig-pattern.md](../admin-multisig-pattern.md). |

## Consequences

- The treasury is small and can be reviewed on its own.
- A DAO can run governance without a treasury.
- Deployment has an extra contract to initialize, and execution costs an extra cross-contract call.
- The two contracts share an interface that must be kept in step: the `disburse` signature
  and the treasury action types are declared in both.
  They differ at the time of writing: the treasury's `disburse` takes a `proposal_id` that
  governance does not pass, so treasury payments fail until the two are aligned.
- Separation does not protect funds from a compromised governance admin. The admin can
  upgrade governance, and the treasury trusts whatever code runs at that address.
- The governance address is permanent. Replacing the governance contract, rather than
  upgrading it, requires moving the funds to a new treasury by proposal.

## References

- [`contracts/treasury/src/lib.rs`](../../contracts/treasury/src/lib.rs)
- [Treasury API](../api/treasury.md)

# ADR-003: Snapshot Voting with Balance at Proposal Creation

**Status:** Accepted (Implemented)  
**Date:** 2026-05-17  
<!-- . -->
**Revised:** 2026-05-29

## Context

Token-weighted voting requires capturing each voter's balance. Two approaches exist:
1. **Pre-snapshot**: Record all balances at proposal creation time
2. **Live balance**: Fetch balance at the moment of voting

The original decision (ADR-003 v1) was to use live balance for simplicity. However, this enables an attack vector: a whale could accumulate tokens, vote, and immediately sell (or coordinate a flash-accumulation attack across blocks).

## Decision

Snapshot voting is the target design. Live balance is no longer read at vote time.

- `create_proposal` sets `snapshot_ledger = env.ledger().sequence()` at proposal creation time. The field is immutable after proposal creation.
- `cast_vote` fetches voting power using `token.balance_at(voter, proposal.snapshot_ledger)`.
- `balance_at(owner, ledger)` returns the owner's balance as of the given ledger sequence (inclusive: a snapshot recorded at ledger `L` reflects all transfers applied up to and including ledger `L`). If no snapshot exists at or before the requested ledger for that owner, the token contract falls back to the owner's live balance.
- Delegated voting power is resolved through `get_delegated_weight(voter, proposal.snapshot_ledger)`, which aggregates the voter's own snapshot balance and the snapshot balances of accounts that delegated to them.

## Rationale

**Original Live Balance Approach:**
- Simple to implement
- O(1) per voter
- Mitigates flash-loan attacks (loan must be repaid before transaction ends)

**Updated Snapshot Approach:**
- Prevents whale attack: attacker cannot accumulate tokens after proposal creation and vote with them
- Prevents coordinated token hoarding: multiple parties cannot accumulate balance between blocks
- Vote weight is deterministic: given the proposal's snapshot_ledger, the voting power is deterministic regardless of when voting occurs
- Storage overhead: one u32 field per proposal (snapshot_ledger)
- Requires token contract to implement `balance_at(owner, ledger)` — already implemented via BalanceSnapshot storage

## Consequences

- Voting power is fixed at proposal creation, not vote time
- A voter who acquires tokens after proposal creation cannot vote with those tokens
- A voter who sells tokens after proposal creation still retains their voting power from the snapshot
- Flash-accumulation attacks are prevented: attacker must accumulate before proposal creation
- Whale attacks are prevented: large token buyers cannot instantly vote by accumulating post-creation

## Migration Path

The migration from ADR-003 v1 (live balance) is complete:
1. Governance contract stores `snapshot_ledger = env.ledger().sequence()` at proposal creation
2. `cast_vote` uses `token.balance_at(voter, proposal.snapshot_ledger)`
3. Token contract has BalanceSnapshot storage (already present)
4. Tests mint tokens before proposal creation and demonstrate attack vectors and their mitigation

## Example: Computing Vote Weight

A voter or keeper computing vote weight for a proposal must always use the proposal's `snapshot_ledger`, never the current ledger sequence:

```rust
// 1. Read the proposal to obtain its immutable snapshot ledger.
let proposal = governance.get_proposal(&proposal_id);

// 2. Own weight: balance as of the proposal's snapshot ledger.
let own_weight = token.balance_at(&voter, proposal.snapshot_ledger);

// 3. Delegated weight: snapshot balances of accounts that delegated to `voter`.
let delegated_weight = governance.get_delegated_weight(&voter, proposal.snapshot_ledger);

// 4. Total vote weight used by `cast_vote`.
let total_weight = own_weight + delegated_weight;
```

Incorrect usage (do not do this):

```rust
// WRONG: reads live balance at vote time, bypassing the snapshot.
let weight = token.balance_at(&voter, env.ledger().sequence());
```

A keeper previewing an upcoming vote should follow the same pattern: pass `proposal.snapshot_ledger` to both `balance_at` and `get_delegated_weight` so the preview matches the weight `cast_vote` will record.

## References

- Token contract balance_at implementation: `contracts/token/src/storage.rs`
- Integration tests demonstrating snapshot voting behavior
- Frontend wallet/balance state is managed via Zustand (replacing React Context) — see [ADR-008: Frontend State Management](./ADR-008-frontend-state-management.md)


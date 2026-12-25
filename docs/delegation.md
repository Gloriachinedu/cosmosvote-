# Vote Delegation

CosmosVote supports **simple (liquid democracy-style) delegation**: a token holder can delegate their voting power to a trusted representative without transferring their tokens.

---

## Model

- **One-level delegation only** — A delegates to B. B votes with their own balance. A cannot vote while delegated.
- **Tokens stay in the owner's wallet** — delegation is a separate on-chain record; balances are unaffected.
- **One active delegation at a time** — an owner must `undelegate` before delegating to a different address.
- **Delegate votes with their own balance** — the governance contract uses `get_delegated_weight(voter, delegators)` to accumulate weight. Since Soroban has no reverse-lookup, the caller must supply the list of delegators. For the current on-chain flow, each voter's weight equals their own balance; off-chain indexers can supply delegator lists for richer weight calculation.

---

## Token Contract API

### `delegate(owner, delegate_to) → Result<(), ContractError>`

Delegates `owner`'s voting power to `delegate_to`.

- `owner` must sign (`require_auth`)
- `owner != delegate_to` (cannot delegate to self)
- `owner` must not already have an active delegation

**Errors:** `CannotDelegateSelf` (30), `AlreadyDelegating` (31)

### `undelegate(owner) → Result<(), ContractError>`

Removes the active delegation, restoring `owner`'s direct voting power.

- `owner` must sign (`require_auth`)
- `owner` must have an active delegation

**Errors:** `NotDelegating` (32)

### `get_delegation(owner) → Option<Address>`

Returns the current delegate for `owner`, or `None` if not delegating.

### `get_delegated_weight(voter, delegators: Vec<Address>) → i128`

Returns `voter`'s own balance plus the balances of any `delegators` who have delegated to `voter`. Delegators whose stored delegate does not match `voter` are ignored.

**How it is called:**

The governance contract calls `get_delegated_weight(voter, [])` (empty delegator list) during `cast_vote`, so the on-chain voting weight equals the voter's own balance only. To credit delegated weight from known delegators, an off-chain indexer or keeper can supply the full delegator list:

```rust
// On-chain (inside governance.cast_vote) — own balance only:
let weight = token.get_delegated_weight(&voter, &vec![&env]);

// Off-chain keeper / frontend — includes delegated weight:
let delegators = vec![alice, carol];        // addresses that delegated to Bob
let weight = token.get_delegated_weight(&bob, &delegators);
// weight = bob.balance + alice.balance + carol.balance
```

---

## Governance Behavior

- **Delegators cannot vote directly.** If `voter` has an active delegation, `cast_vote` returns `NoVotingPower`.
- **Delegates vote with their own balance.** The governance contract calls `get_delegated_weight(voter, [])` (empty delegator list), so the weight equals the voter's own balance. To include delegated weight, an off-chain caller can supply the delegator list.
- **Vote weight is snapshot-based.** Balances are read as of the proposal's `snapshot_ledger` (captured at proposal creation), not as live balances at vote time. Transfers made after the snapshot do not change any voter's or delegator's weight for that proposal.
- **Undelegating restores voting power** immediately for future proposals.

---

## Worked Examples

### Example 1 — Basic delegation and voting

Alice holds 10 M VOTE tokens and wants Bob (who has 5 M) to vote on her behalf.

```
Initial state:
  Alice: 10,000,000 VOTE, no active delegation
  Bob:    5,000,000 VOTE, no active delegation

Step 1: Alice delegates to Bob
  token.delegate(&alice, &bob)   → Ok(())
  get_delegation(&alice)         → Some(bob)

Step 2: A proposal is created. Bob votes Yes.
  governance.cast_vote(&bob, proposal_id, Vote::Yes)
  → Bob's on-chain weight = 5,000,000  (own balance, delegator list is [])

Step 3: Alice attempts to vote on the same proposal.
  governance.cast_vote(&alice, proposal_id, Vote::No)
  → Err(NoVotingPower)  ← Alice has an active delegation
```

### Example 2 — Undelegating and voting directly

Continuing from Example 1, Alice wants to vote on a new proposal herself.

```
Step 4: Alice undelegates.
  token.undelegate(&alice)       → Ok(())
  get_delegation(&alice)         → None

Step 5: A new proposal is created. Alice votes directly.
  governance.cast_vote(&alice, proposal_id_2, Vote::Yes)
  → Alice's weight = 10,000,000  (own balance restored)
```

### Example 3 — Off-chain full delegated weight

An off-chain indexer supplies the delegator list to compute full voting power.

```
State:
  Bob:    5,000,000 VOTE
  Alice: 10,000,000 VOTE, delegated to Bob
  Carol:  3,000,000 VOTE, delegated to Bob

Off-chain call (not executed on-chain by default):
  token.get_delegated_weight(&bob, vec![alice, carol])
  → 5,000,000 + 10,000,000 + 3,000,000 = 18,000,000
```

> **On-chain note:** The governance contract currently supplies an **empty** delegator list, so Bob's on-chain vote weight is 5,000,000 regardless of how many addresses have delegated to him. The off-chain computation above is informational only.

### Example 4 — Changing delegate (requires undelegation first)

```
Alice delegates to Bob:
  token.delegate(&alice, &bob)   → Ok(())

Alice wants to delegate to Carol instead:
  token.delegate(&alice, &carol) → Err(AlreadyDelegating)  ← must undelegate first

Alice undelegates, then re-delegates:
  token.undelegate(&alice)       → Ok(())
  token.delegate(&alice, &carol) → Ok(())
  get_delegation(&alice)         → Some(carol)
```

---

## Edge Cases

### Self-delegation is rejected

An owner cannot delegate to themselves. This prevents a no-op that would waste gas and confuse vote-weight logic.

```
token.delegate(&alice, &alice)   → Err(CannotDelegateSelf)  // error code 30
```

### Undelegating when not delegating

Calling `undelegate` with no active delegation fails cleanly.

```
token.undelegate(&alice)         → Err(NotDelegating)  // error code 32
```

### Delegating when already delegating

An owner with an active delegation must call `undelegate` first; a second `delegate` call is rejected.

```
token.delegate(&alice, &bob)     → Ok(())
token.delegate(&alice, &carol)   → Err(AlreadyDelegating)  // error code 31
```

### Delegating to an address with zero balance

Delegation succeeds even if the delegate has zero tokens. The delegator's voting power is silenced but the delegate's on-chain weight remains zero until they acquire tokens.

### Delegation to a non-existent address

No check is performed on whether the delegate address has ever interacted with the contract. The delegation is stored as-is.

### Proposals created before undelegation

If Alice delegated before a proposal was created, she cannot vote on that proposal even after undelegating, because `cast_vote` reads the delegation state **at vote time**. Undelegating restores voting power only for future votes.

### Token transfers during an active delegation

Vote weight is **not** a live balance read. It is computed from the balance
**snapshot taken at proposal creation** (`snapshot_ledger`). Consequently,
transferring tokens after delegating — but before the delegate votes — does
**not** change the delegate's vote weight for that proposal.

- The snapshot is captured per proposal, at the ledger recorded in
  `proposal.snapshot_ledger`.
- `get_delegated_weight` (and the governance contract's weight calculation)
  resolves each address's balance **as of that snapshot**, not the current
  ledger balance.
- Transfers that happen after `snapshot_ledger` affect only proposals created
  **after** the transfer (i.e. with a later snapshot), never the in-flight one.
- This applies equally to the voter's own balance and to any delegator's
  balance supplied in the delegator list.

#### Worked Example — Alice delegates, then transfers half her tokens

```
Initial state (at proposal creation, snapshot_ledger = L):
  Alice: 10,000,000 VOTE, no active delegation
  Bob:    5,000,000 VOTE
  Carol:  0 VOTE

Step 1: Alice delegates to Bob.
  token.delegate(&alice, &bob)   → Ok(())
  get_delegation(&alice)         → Some(bob)

Step 2: A proposal is created. Its snapshot is taken at ledger L.
  Snapshot balances: Alice = 10,000,000, Bob = 5,000,000, Carol = 0

Step 3: Alice transfers half her tokens to Carol (after the snapshot).
  token.transfer(&alice, &carol, 5_000_000)   → Ok(())
  Live balances now: Alice = 5,000,000, Bob = 5,000,000, Carol = 5,000,000

Step 4: Bob votes Yes on the proposal.
  governance.cast_vote(&bob, proposal_id, Vote::Yes)
  → Bob's on-chain weight = 5,000,000
    (own balance at snapshot_ledger L; delegator list is [])

  Off-chain full delegated weight for the same proposal:
  token.get_delegated_weight(&bob, vec![alice])   // resolved at snapshot L
  → 5,000,000 + 10,000,000 = 15,000,000
    (Alice's snapshot balance of 10,000,000, NOT her post-transfer 5,000,000)

Step 5: A new proposal is created (snapshot_ledger = L2 > transfer ledger).
  Snapshot balances: Alice = 5,000,000, Bob = 5,000,000, Carol = 5,000,000
  Off-chain full delegated weight:
  token.get_delegated_weight(&bob, vec![alice])   // resolved at snapshot L2
  → 5,000,000 + 5,000,000 = 10,000,000
```

**Summary of behaviour:** vote weight is **snapshot-based**, not live-balance
based. Alice's transfer to Carol does not retroactively reduce Bob's weight on
the proposal whose snapshot predates the transfer; it only affects proposals
snapshotted after the transfer. Carol's new 5,000,000 tokens likewise count
only for proposals created after the transfer.

---

## Cycle Detection

`delegate()` detects and rejects **direct delegation cycles** (A→B, B→A):

- If A delegates to B, any subsequent attempt by B to delegate back to A
  returns `DelegationCycle` (error code 33).
- Self-delegation (A→A) continues to return `CannotDelegateSelf` (error code 30).

```
Alice delegates to Bob  → Ok
Bob delegates to Alice  → Err(DelegationCycle)  ← rejected
```

**Multi-hop delegation is not supported.** The contract stores a single
delegation target per address. `get_delegated_weight` accepts an explicit
`delegators` list controlled by the caller and accumulates weight one level
deep only. Callers must not supply cyclic delegator lists to
`get_delegated_weight`.

**Why only direct cycles?** The contract does not walk the full delegation
graph on every `delegate()` call (that would be O(n) storage reads). Only the
immediate reverse link is checked. Multi-hop cycles (A→B→C→A) are not
detected on-chain; callers building delegator lists off-chain must ensure they
don't supply circular inputs to `get_delegated_weight`.

---

## Delegated vs. Non-Delegated Voting — Comparison

| Attribute | Non-delegated voter | Delegated voter | Delegate (recipient of delegation) |
|-----------|--------------------|-----------------|------------------------------------|
| Can vote directly? | ✅ Yes | ❌ No (`NoVotingPower`) | ✅ Yes |
| Voting weight (on-chain) | Own balance at `snapshot_ledger` | — (cannot vote) | Own balance at `snapshot_ledger` (delegator list = []) |
| Voting weight (off-chain, full list) | Own balance at `snapshot_ledger` | — (cannot vote) | Own + all delegators' balances, each at `snapshot_ledger` |
| Tokens transferred? | No | No | No |
| Effect of transferring tokens after delegation | n/a | n/a | No change to weight for proposals snapshotted before the transfer; affects only later proposals |
| Can hold tokens? | Yes | Yes | Yes |
| Can create proposals? | Yes (if balance ≥ min) | Yes (if balance ≥ min) | Yes (if balance ≥ min) |
| Effect of undelegating | — | Restores direct voting power immediately | Delegation record removed; no effect on delegate's own balance |
| Cycle prevention | n/a | Direct cycle check on delegate() | Same |

---

## Events

| Event topic | Data | Description |
|-------------|------|-------------|
| `(token, delegate)` | `(owner, delegate_to)` | Delegation created |
| `(token, undelegt)` | `owner` | Delegation removed |

---

## Error Codes

| Code | Name | Description |
|------|------|-------------|
| 30 | `CannotDelegateSelf` | Owner tried to delegate to themselves |
| 31 | `AlreadyDelegating` | Owner already has an active delegation |
| 32 | `NotDelegating` | Undelegate called with no active delegation |
| 33 | `DelegationCycle` | Delegation would create a direct cycle (A→B, B→A) |

---

## FAQ

### Q: What happens to delegated votes if my delegate delegates to someone else?

**A:** Multi-hop delegation is not supported. The contract stores a single delegation target per address, and `get_delegated_weight` accumulates weight only one level deep. If Bob (who holds Alice's delegation) tries to delegate to Carol, the call succeeds only if it does not create a direct cycle; Alice's delegation still points at Bob, and Alice's balance is never credited to Carol. If Carol is Alice, the call is rejected with `DelegationCycle` (error code 33). See `test_delegate_cycle_rejected` and `test_delegate_cycle_self` in `contracts/token/src/test.rs`.

### Q: Does delegation affect my token balance or transfer my tokens?

**A:** No. Delegation is a separate on-chain record; balances are unaffected and tokens stay in the owner's wallet. `delegate` and `undelegate` never move tokens. See `test_delegate_does_not_change_balance` in `contracts/token/src/test.rs`.

### Q: What happens to my delegation if I transfer my tokens?

**A:** The delegation record is unaffected by transfers. The record is keyed by owner address, not by balance, so it persists after a transfer. However, the weight credited to the delegate (via `get_delegated_weight`) reflects the delegator's *current* balance, so transferring tokens away reduces the weight the delegate can claim. See `test_delegation_persists_after_transfer` in `contracts/token/src/test.rs`.

### Q: Can I still vote directly while I have an active delegation?

**A:** No. If `voter` has an active delegation, `governance.cast_vote` returns `NoVotingPower`. You must call `undelegate` before voting directly. See `test_delegator_cannot_vote` in `contracts/governance/src/test.rs`.

### Q: How do I change my delegate to a different address?

**A:** You must call `undelegate` first, then `delegate` to the new address. A second `delegate` call while a delegation is active returns `AlreadyDelegating` (error code 31). See `test_delegate_already_delegating` and `test_change_delegate_requires_undelegate` in `contracts/token/src/test.rs`.

### Q: Can I delegate to an address that has zero balance?

**A:** Yes. Delegation succeeds even if the delegate holds zero tokens. The delegator's voting power is silenced, but the delegate's on-chain weight remains zero until they acquire tokens. See `test_delegate_zero_balance` in `contracts/token/src/test.rs`.

### Q: Does delegation survive proposal creation? Can I vote on a proposal created before I undelegated?

**A:** `cast_vote` reads the delegation state **at vote time**. If you delegated before a proposal was created, you cannot vote on that proposal while the delegation is active; undelegating restores your voting power for future votes. See `test_undelegate_restores_voting_power` in `contracts/governance/src/test.rs`.

### Q: When does undelegation take effect relative to voting?

**A:** Immediately. Once `undelegate` succeeds, `get_delegation` returns `None` and the owner can vote directly on subsequent `cast_vote` calls. Any vote already cast by the delegate is not retroactively changed. See `test_undelegate_restores_voting_power` in `contracts/governance/src/test.rs`.

### Q: How does cycle detection work?

**A:** `delegate()` checks only the immediate reverse link: if A delegates to B, a subsequent attempt by B to delegate back to A returns `DelegationCycle` (error code 33). Self-delegation (A→A) returns `CannotDelegateSelf` (error code 30). Multi-hop cycles (A→B→C→A) are not detected on-chain because the contract does not walk the full delegation graph; off-chain callers building delegator lists must avoid circular inputs to `get_delegated_weight`. See `test_delegate_cycle_rejected` and `test_delegate_cycle_self` in `contracts/token/src/test.rs`.

### Q: What happens if I call `undelegate` when I am not delegating?

**A:** The call fails cleanly with `NotDelegating` (error code 32). See `test_undelegate_not_delegating` in `contracts/token/src/test.rs`.

---

## See Also

- [docs/api/token.md](./api/token.md) — Full token contract API reference including `delegate`, `undelegate`, `get_delegation`, `get_delegated_weight`
- [docs/api/governance.md](./api/governance.md) — Governance contract API reference including `cast_vote`
- [README.md](../README.md#vote-delegation) — Quick overview of vote delegation

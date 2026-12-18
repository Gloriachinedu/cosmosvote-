# Soroban Development Gotchas

> **Review status:** This document is a draft and **must be reviewed by a developer with Soroban production experience** before being considered final. See the [Review Checklist](#review-checklist) at the bottom.

This page collects the top 10 platform-specific pitfalls that developers new to Soroban hit. Each section explains the surprise, shows a minimal example, and links to the relevant contract source in this repository.

**Related docs:** [Getting Started](./GETTING_STARTED.md) · [Architecture](./ARCHITECTURE.md)

---

## 1. Storage TTL expiry (and bumping)

Soroban storage is **not permanent by default**. Every ledger entry has a time-to-live (TTL) measured in ledgers. If an entry's TTL reaches zero, the entry is **archived** and reads will fail (or return nothing) until it is restored.

- `persistent()` entries have a longer default TTL but still expire.
- `temporary()` entries expire quickly and are meant for short-lived data.
- `instance()` entries live with the contract instance and share its TTL.

You must **bump** TTLs proactively, usually on every read/write of long-lived data.

```rust
use soroban_sdk::{contract, contractimpl, contracttype, Env};

#[contracttype]
pub enum DataKey {
    Config,
}

#[contract]
pub struct MyContract;

#[contractimpl]
impl MyContract {
    pub fn set_config(env: Env, value: u32) {
        let key = DataKey::Config;
        env.storage().persistent().set(&key, &value);
        // Extend TTL so the entry survives well past the current ledger.
        env.storage().persistent().extend_ttl(&key, 100_000, 200_000);
    }

    pub fn get_config(env: Env) -> u32 {
        let key = DataKey::Config;
        // Bump on read too: reads do not refresh TTL automatically.
        env.storage().persistent().extend_ttl(&key, 100_000, 200_000);
        env.storage().persistent().get(&key).unwrap_or(0)
    }
}
```

**Gotchas within the gotcha:**

- `extend_ttl` takes `(threshold, extend_to)`. If the current TTL is already above `threshold`, nothing happens. Pick values that match your contract's expected activity cadence.
- Bumping TTL **costs fees and instructions** — do it deliberately, not on every single access in a hot loop.
- Archived entries can be restored via the `RestoreFootprint` operation, but your contract logic must tolerate the "missing" state in the meantime.

**See also:** storage helpers in [`contracts/`](../contracts/) — search for `extend_ttl`.

---

## 2. Instruction budget limits per transaction

Every transaction has a **hard instruction budget**. Exceeding it aborts the transaction — there is no "partial success". Budget is consumed by host functions, storage access, crypto operations, and cross-contract calls.

Common causes of budget blowups:

- Iterating over large collections in a single call.
- Doing many storage reads/writes in a loop.
- Expensive crypto (e.g. signature verification) repeated per item.
- Deep or wide cross-contract call trees.

```rust
// BAD: unbounded loop can exhaust the instruction budget.
pub fn sum_all(env: Env, keys: Vec<u32>) -> u64 {
    let mut total = 0u64;
    for k in keys.iter() {
        total += env.storage().persistent().get(&k).unwrap_or(0);
    }
    total
}

// BETTER: paginate so each transaction stays within budget.
pub fn sum_page(env: Env, keys: Vec<u32>, start: u32, limit: u32) -> u64 {
    let mut total = 0u64;
    let end = (start + limit).min(keys.len());
    for i in start..end {
        let k = keys.get(i).unwrap();
        total += env.storage().persistent().get(&k).unwrap_or(0);
    }
    total
}
```

**Tip:** Use the test environment's budget introspection (`env.budget()`) to measure instruction usage in unit tests and set regression thresholds.

**See also:** [`contracts/`](../contracts/) for paginated patterns.

---

## 3. `no_std` constraints (no `std`, limited allocator)

Soroban contracts compile to WASM and run in a **`no_std`** environment. That means:

- **No `std` collections** (`HashMap`, `Vec` from `std`, etc.). Use `soroban_sdk` types (`Map`, `Vec`, `Bytes`, `Symbol`, `String`) instead.
- **No `std::time`, `std::fs`, threads, or networking.**
- **No floating point** (see gotcha #10).
- The allocator is present but **limited** — large or unbounded allocations can fail or blow the budget.

```rust
#![no_std]

use soroban_sdk::{contract, contractimpl, Env, Map, Symbol, Vec};

#[contract]
pub struct Counter;

#[contractimpl]
impl Counter {
    // Use soroban_sdk::Map, not std::collections::HashMap.
    pub fn tally(env: Env, items: Vec<Symbol>) -> Map<Symbol, u32> {
        let mut counts: Map<Symbol, u32> = Map::new(&env);
        for item in items.iter() {
            let prev = counts.get(item.clone()).unwrap_or(0);
            counts.set(item, prev + 1);
        }
        counts
    }
}
```

**Gotchas within the gotcha:**

- `soroban_sdk` collections are **host-backed** and their operations cost instructions — they are not free like in-memory `std` collections.
- Avoid building huge temporary collections; prefer streaming/paginating.
- `format!` and `println!` are unavailable — use `soroban_sdk` logging or return values for debugging.

---

## 4. WASM binary size limits

Deployed contract WASM must fit within the network's **maximum contract size** (currently on the order of tens of kilobytes; check the current network limits before shipping). Oversized binaries are rejected at upload/deploy time.

Practical ways to stay small:

- Avoid pulling in heavy dependencies; audit your `Cargo.toml`.
- Build with `--release` and the recommended profile (see `Cargo.toml` in the repo root).
- Strip debug info and unused code (`opt-level = "z"`, `lto = true`, `panic = "abort"` in the release profile).
- Split large contracts into multiple contracts if needed.

```toml
# Cargo.toml (release profile for small WASM)
[profile.release]
opt-level = "z"
lto = true
codegen-units = 1
panic = "abort"
strip = true
```

**Tip:** Check the built artifact size after every dependency change. A single heavy crate can push you over the limit.

---

## 5. Ledger entry size limits

Individual ledger entries (storage values, contract data, etc.) have a **maximum size**. Writing a value larger than the limit fails the transaction.

- Keep stored values compact; store large blobs off-chain and keep a hash/pointer on-chain.
- Split large records across multiple keys if necessary.
- Be mindful that `Map`/`Vec` values serialize into a single entry — a big collection can exceed the limit.

```rust
// BAD: storing an unbounded blob in one entry.
// env.storage().persistent().set(&key, &huge_bytes);

// BETTER: store a hash on-chain, keep the blob off-chain.
use soroban_sdk::{Bytes, BytesN, Env};

pub fn set_blob_hash(env: Env, hash: BytesN<32>) {
    env.storage().persistent().set(&"blob_hash", &hash);
}
```

---

## 6. Auth and `require_auth` patterns

Soroban uses **explicit authorization**. A contract cannot act on behalf of an address unless that address has authorized the call. Forgetting `require_auth` is a **security bug**; calling it in the wrong place causes confusing failures.

- Call `address.require_auth()` (or `require_auth_for_args`) at the start of any function that mutates state on behalf of `address`.
- Auth checks are **per-invocation** and propagate through the call tree.
- In tests, `env.mock_all_auths()` bypasses real auth — see gotcha #9.

```rust
use soroban_sdk::{contract, contractimpl, Address, Env};

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn withdraw(env: Env, owner: Address, amount: i128) {
        // MUST authorize before mutating state on the owner's behalf.
        owner.require_auth();
        // ... transfer logic ...
    }
}
```

**Gotchas within the gotcha:**

- `require_auth` on the wrong address (e.g. the contract instead of the user) will fail at runtime.
- Auth is checked against the **invocation tree**; sub-invocations inherit the authorization context.
- Never rely on `mock_all_auths()` behavior in production code paths.

---

## 7. Cross-contract call costs

Cross-contract calls are powerful but **expensive**: each call consumes instructions and can trigger additional storage/auth work in the callee. Deep call chains multiply cost.

- Batch work in a single contract when possible.
- Avoid calling another contract inside a loop over many items.
- Remember that a failed sub-call can abort the whole transaction (no partial rollback of the caller's intent beyond the transaction boundary).

```rust
// BAD: cross-contract call inside a loop.
// for item in items.iter() { other_contract.process(&item); }

// BETTER: pass the batch to the callee once.
// other_contract.process_batch(&items);
```

**See also:** cross-contract interfaces in [`contracts/`](../contracts/).

---

## 8. Event emission costs

Events are how off-chain indexers observe contract activity, but **emitting events costs instructions and fees**, and events are subject to size/count limits.

- Emit events for meaningful state transitions, not for debugging noise.
- Keep event payloads small and structured.
- Avoid emitting inside tight loops.

```rust
use soroban_sdk::{contract, contractimpl, symbol_short, Env};

#[contract]
pub struct Token;

#[contractimpl]
impl Token {
    pub fn transfer(env: Env, from: u128, to: u128, amount: i128) {
        // ... transfer logic ...
        env.events().publish((symbol_short!("transfer"), from, to), amount);
    }
}
```

**Tip:** In tests, inspect emitted events with `env.events().all()` to assert behavior without relying on logs.

---

## 9. Test environment differences (`mock_all_auths`, ledger time)

The Soroban test environment (`soroban_sdk::testutils`) differs from the real network in ways that hide bugs:

- **`env.mock_all_auths()`** makes every `require_auth` pass. Tests that use it will **not** catch missing or wrong auth checks. Add at least one test **without** `mock_all_auths` to verify auth.
- **Ledger time** is controlled via `env.ledger().set_timestamp(...)` / `set_sequence_number(...)`. Time-dependent logic (TTL, deadlines) must be tested by advancing the ledger explicitly.
- **Budget** is generous by default; use `env.budget()` to assert your contract stays within realistic limits.
- **Storage TTL** does not expire on its own in tests unless you advance the ledger sequence past the TTL.

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Ledger;

    #[test]
    fn respects_deadline() {
        let env = Env::default();
        // Do NOT mock auth here if you want to verify auth behavior.
        env.ledger().set_timestamp(1_000);
        // ... invoke contract and assert ...
    }
}
```

**Gotchas within the gotcha:**

- A test that passes only with `mock_all_auths()` may fail on-chain.
- Always test TTL expiry by advancing the ledger sequence number.

---

## 10. Deterministic execution and no floating point

Soroban execution must be **deterministic** across all validators. Consequently:

- **No floating point** (`f32`/`f64`) in contract logic — it is not supported and is non-deterministic across platforms.
- **No randomness** from the environment; use explicit, verifiable inputs.
- **No system time**; use `env.ledger().timestamp()` (which is deterministic per ledger).
- **No hash-map iteration order dependence** — `soroban_sdk::Map` iteration order should not be relied upon for consensus-critical logic.

```rust
// BAD: floating point is not allowed.
// let rate = amount as f64 * 0.05;

// BETTER: use fixed-point integer math.
// 5% expressed in basis points (500 bps = 5%).
pub fn fee(amount: i128) -> i128 {
    amount * 500 / 10_000
}
```

**Tip:** Represent percentages and rates as integers (basis points, scaled integers) and document the scaling factor.

---

## Quick reference table

| # | Pitfall | Key takeaway |
|---|---------|--------------|
| 1 | Storage TTL expiry | Bump TTL on read/write; handle archived entries |
| 2 | Instruction budget | Paginate; measure with `env.budget()` |
| 3 | `no_std` constraints | Use `soroban_sdk` collections; no `std` |
| 4 | WASM size limits | Keep deps lean; use size-optimized release profile |
| 5 | Ledger entry size | Store hashes/pointers; split large records |
| 6 | Auth patterns | `require_auth` before mutating on behalf of an address |
| 7 | Cross-contract costs | Batch calls; avoid calls in loops |
| 8 | Event costs | Emit meaningful, small events; avoid loops |
| 9 | Test env differences | Test without `mock_all_auths`; advance ledger time |
| 10 | Determinism / no floats | Integer/fixed-point math; no randomness |

---

## Review Checklist

Before this document is considered final, a developer with **Soroban production experience** should verify:

- [ ] TTL bumping guidance matches current network defaults and `extend_ttl` semantics.
- [ ] Instruction budget and WASM/ledger size limits reflect current network parameters (these change over time).
- [ ] `no_std` and allocator guidance is accurate for the current SDK version.
- [ ] Auth examples reflect current `require_auth` / `require_auth_for_args` APIs.
- [ ] Test environment examples match the current `testutils` API.
- [ ] All links to contract source files resolve correctly.

---

*Last updated: draft — pending production-experience review.*
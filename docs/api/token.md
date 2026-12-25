# Token Contract API Reference

Full reference for every public function in the CosmosVote token contract (SEP-41 compatible).

---

## SEP-41 Compliance Checklist

The token contract targets the [SEP-41](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0041.md) fungible token interface. The table below lists every function required or recommended by SEP-41, its status in this contract, and behaviour notes.

| SEP-41 Function | Status | Behaviour Notes |
|-----------------|--------|-----------------|
| `total_supply() -> i128` | Implemented | Returns the current total supply; increases on `mint`, decreases on `burn` / `burn_self`. |
| `balance(owner: Address) -> i128` | Implemented | Returns the balance of `owner`; returns `0` for addresses with no recorded balance. |
| `balance_of(owner: Address) -> i128` | Implemented | Alias for `balance`, provided for SEP-41 compatibility. |
| `allowance(owner: Address, spender: Address) -> i128` | Implemented | Returns the amount `spender` may transfer on behalf of `owner`. |
| `transfer(from: Address, to: Address, amount: i128)` | Implemented | Requires `from` authorization. Rejects `amount <= 0` (`InvalidAmount`) and insufficient balance (`InsufficientBalance`). |
| `transfer_from(spender: Address, from: Address, to: Address, amount: i128)` | Implemented | Requires `spender` authorization. Consumes allowance; fails with `AllowanceExceeded` if allowance < `amount`. |
| `approve(owner: Address, spender: Address, amount: i128)` | Implemented | Requires `owner` authorization. `amount == 0` revokes the allowance; negative amounts fail with `InvalidAmount`. |
| `name() -> String` | Implemented | Returns the token name set at `initialize`. |
| `symbol() -> String` | Implemented | Returns the token symbol set at `initialize`. |
| `decimals() -> u32` | Implemented | Returns the decimal places set at `initialize` (typically `7`). |
| `mint(to: Address, amount: i128)` | Implemented (admin-gated) | Mints new tokens to `to`. Requires the admin address and admin authorization; see deviations below. |
| `burn(from: Address, amount: i128)` | Implemented (admin-gated) | Burns tokens from `from`. Requires the admin address and admin authorization; see deviations below. |
| `burn_from(spender: Address, from: Address, amount: i128)` | Not applicable | SEP-41's allowance-based burn is not exposed. Self-burning is provided via `burn_self` instead; see deviations below. |

### Deviations from SEP-41

| Deviation | Rationale |
|-----------|-----------|
| `mint` and `burn` are admin-gated and take an explicit `admin: Address` parameter rather than being unrestricted or caller-authorized. | Supply is centrally controlled by the contract admin (the governance-controlled treasury). Passing `admin` explicitly lets the contract verify `NotAdmin` and require admin authorization on every supply change. |
| Self-burn is exposed as `burn_self(owner, amount)` rather than SEP-41's `burn_from(spender, from, amount)`. | `burn_self` requires only `owner` authorization and burns from the caller's own balance, which is the common integrator use case. Allowance-based burning is intentionally omitted to reduce the attack surface of the allowance mechanism. |
| `balance_of` is provided as an alias of `balance`. | Some SEP-41 tooling and wallets call `balance_of`; keeping both names avoids breaking either convention. |
| Additional non-SEP-41 functions are exposed: `initialize`, `admin`, `version`, `transfer_admin`, and `get_delegated_weight`. | These support contract lifecycle, admin management, and governance vote-weight calculation. They are extensions and do not alter SEP-41 function behaviour. |
| `get_delegated_weight(voter, delegators)` is a CosmosVote-specific extension. | Computes voting weight as the voter's own balance plus the current balances of supplied delegators (one level deep, no snapshotting). It is not part of SEP-41 and is documented separately below. |

---

## `initialize`

```rust
pub fn initialize(
    env: Env,
    admin: Address,
    initial_supply: i128,
    name: String,
    symbol: String,
    decimals: u32,
) -> Result<(), ContractError>
```

**Parameters**

| Name | Type | Description |
|------|------|-------------|
| `admin` | `Address` | Receives initial supply and admin privileges |
| `initial_supply` | `i128` | Total tokens minted to admin at initialization |
| `name` | `String` | Human-readable token name (e.g., `"CosmosVote Token"`) |
| `symbol` | `String` | Ticker symbol (e.g., `"VOTE"`) |
| `decimals` | `u32` | Decimal places (typically `7` for Stellar) |

**Returns:** `Ok(())` on success.

**Errors:** `AlreadyInitialized (1)` if called more than once.

**Example**

```rust
token.initialize(
    &admin,
    &1_000_000_000i128,
    &String::from_str(&env, "CosmosVote Token"),
    &String::from_str(&env, "VOTE"),
    &7u32,
);
```

---

## `total_supply`

```rust
pub fn total_supply(env: Env) -> i128
```

**Returns:** Current total token supply (increases on mint, decreases on burn).

---

## `balance`

```rust
pub fn balance(env: Env, owner: Address) -> i128
```

**Returns:** Token balance of `owner`. Returns `0` for addresses with no balance.

---

## `balance_of`

```rust
pub fn balance_of(env: Env, owner: Address) -> i128
```

Alias for `balance`. Provided for SEP-41 compatibility.

---

## `allowance`

```rust
pub fn allowance(env: Env, owner: Address, spender: Address) -> i128
```

**Returns:** Amount `spender` is approved to transfer on behalf of `owner`.

---

## `name`

```rust
pub fn name(env: Env) -> String
```

**Returns:** Token name (SEP-41).

---

## `symbol`

```rust
pub fn symbol(env: Env) -> String
```

**Returns:** Token symbol (SEP-41).

---

## `decimals`

```rust
pub fn decimals(env: Env) -> u32
```

**Returns:** Number of decimal places (SEP-41).

### Frontend Formatting

Use `decimals` to convert raw `i128` balances to human-readable amounts:

```typescript
// Fetch decimals once and cache
const decimals = await fetchTokenDecimals(); // calls token.decimals()

// Format a raw balance for display
function formatBalance(raw: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const frac = raw % divisor;
  return `${whole}.${frac.toString().padStart(decimals, '0')} VOTE`;
}
```

The frontend `formatTokenAmount(balance, decimals)` utility in `src/utils.ts` handles this automatically.

---

## `admin`

```rust
pub fn admin(env: Env) -> Address
```

**Returns:** Current admin address.

---

## `version`

```rust
pub fn version(env: Env) -> (u32, u32, u32)
```

**Returns:** Contract version as `(major, minor, patch)`.

---

## `transfer`

```rust
pub fn transfer(
    env: Env,
    from: Address,
    to: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Transfers `amount` tokens from `from` to `to`. `from` must authorize.

**Parameters**

| Name | Type | Description |
|------|------|-------------|
| `from` | `Address` | Must auth; sender |
| `to` | `Address` | Recipient |
| `amount` | `i128` | Must be > 0 |

**Errors**

| Code | Error | Condition |
|------|-------|-----------|
| 3 | `InsufficientBalance` | `from` balance < `amount` |
| 4 | `InvalidAmount` | `amount` ≤ 0 |

**Example**

```rust
token.transfer(&sender, &recipient, &1_000_000i128);
```

---

## `transfer_from`

```rust
pub fn transfer_from(
    env: Env,
    spender: Address,
    from: Address,
    to: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Transfers tokens on behalf of `from` using a pre-approved allowance. `spender` must authorize.

**Errors**

| Code | Error | Condition |
|------|-------|-----------|
| 3 | `InsufficientBalance` | `from` balance < `amount` |
| 4 | `InvalidAmount` | `amount` ≤ 0 |
| 5 | `AllowanceExceeded` | Allowance < `amount` |

---

## `approve`

```rust
pub fn approve(
    env: Env,
    owner: Address,
    spender: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Approves `spender` to transfer up to `amount` tokens from `owner`. `owner` must authorize.

Setting `amount` to `0` revokes the allowance.

**Errors:** `InvalidAmount (4)` if `amount < 0`.

**Example**

```rust
token.approve(&owner, &spender, &500_000i128);
```

---

## `mint`

```rust
pub fn mint(
    env: Env,
    admin: Address,
    to: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Mints `amount` new tokens to `to`. Admin only.

**Errors**

| Code | Error | Condition |
|------|-------|-----------|
| 2 | `NotAdmin` | Caller is not admin |
| 4 | `InvalidAmount` | `amount` ≤ 0 |

**Example**

```rust
token.mint(&admin, &recipient, &10_000_000i128);
```

---

## `burn`

```rust
pub fn burn(
    env: Env,
    admin: Address,
    from: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Burns `amount` tokens from `from`. Admin only.

**Errors**

| Code | Error | Condition |
|------|-------|-----------|
| 2 | `NotAdmin` | Caller is not admin |
| 3 | `InsufficientBalance` | `from` balance < `amount` |
| 4 | `InvalidAmount` | `amount` ≤ 0 |

---

## `burn_self`

```rust
pub fn burn_self(
    env: Env,
    owner: Address,
    amount: i128,
) -> Result<(), ContractError>
```

Burns `amount` of the caller's own tokens. `owner` must authorize.

**Errors**

| Code | Error | Condition |
|------|-------|-----------|
| 3 | `InsufficientBalance` | `owner` balance < `amount` |
| 4 | `InvalidAmount` | `amount` ≤ 0 |

---

## `transfer_admin`

```rust
pub fn transfer_admin(
    env: Env,
    admin: Address,
    new_admin: Address,
) -> Result<(), ContractError>
```

Transfers admin privileges immediately to `new_admin`. Admin only.

> Note: Unlike the governance contract, this is a single-step transfer.

**Errors:** `NotAdmin (2)` if caller is not admin.

---

## `get_delegated_weight`

```rust
pub fn get_delegated_weight(
    env: Env,
    voter: Address,
    delegators: Vec<Address>,
) -> i128
```

**Returns:** The total voting weight of `voter`, computed as the voter's own balance plus the balances of every address in `delegators`.

**Parameters**

| Name | Type | Description |
|------|------|-------------|
| `voter` | `Address` | Address whose own balance is always included |
| `delegators` | `Vec<Address>` | Addresses that have delegated their weight to `voter` |

**Empty `delegators` behaviour**

If `delegators` is empty, the function returns **only the voter's own balance** — it does not error. This is intentional (a voter with no delegators still has their own weight), but it means a caller that accidentally passes an empty list will silently receive a smaller weight than expected. Callers should always source the list from the governance contract's `get_delegators(voter)` rather than constructing it manually.

**Delegation semantics**

- Delegation is **one level deep**: only the direct delegators in the supplied list contribute. If a delegator has itself received delegations, those second-level weights are **not** included.
- Each address in `delegators` contributes its current token balance at call time; no snapshotting is performed.
- Duplicate entries in `delegators` are counted multiple times, so callers must pass a de-duplicated list (as returned by `get_delegators`).
- The `voter` address should not appear in `delegators`; doing so would double-count the voter's own balance.

**Example**

```rust
// Correct: use the governance contract as the source of truth
let delegators = governance.get_delegators(&voter);
let weight = token.get_delegated_weight(&voter, &delegators);

// Empty list: returns voter's own balance only
let own_weight = token.get_delegated_weight(&voter, &Vec::new(&env));
```

---

## Error Code Reference

| Code | Name | Description |
|------|------|-------------|
| 1 | `AlreadyInitialized` | Contract already initialized |
| 2 | `NotAdmin` | Caller is not admin |
| 3 | `InsufficientBalance` | Balance too low for operation |
| 4 | `InvalidAmount` | Amount is zero or negative |
| 5 | `AllowanceExceeded` | Transfer exceeds approved allowance |

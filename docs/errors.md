# Error Reference

This document maps every `ContractError` variant to its numeric code, trigger condition, common causes, and recommended client action. Use the error mapping in `frontend/src/errors.ts` to display friendly messages in your UI.

See also: [Contract API Reference](./api/) · [README](../README.md)

---

## Backend HTTP Errors (RFC 7807)

All backend HTTP services (`backend/src/health.ts`, `backend/src/faucet.ts`) return error
responses as `application/problem+json`, per [RFC 7807](https://www.rfc-editor.org/rfc/rfc7807).
Every error body has the shape:

```json
{
  "type": "https://cosmosvote.dev/errors/not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "No route for GET /unknown.",
  "instance": "/unknown"
}
```

| Field      | Meaning                                                            |
|------------|---------------------------------------------------------------------|
| `type`     | A URI identifying the problem category (`about:blank` if generic). |
| `title`    | Short, human-readable summary of the error type.                   |
| `status`   | The HTTP status code, duplicated in the body for convenience.      |
| `detail`   | Human-readable explanation specific to this occurrence.            |
| `instance` | The request path that produced the error.                          |

Clients should branch on `status` (and, where present, `type`) rather than parsing `title`
or `detail`, which are meant for humans/logs.

### Common statuses

| Status | When it happens |
|--------|------------------|
| 400 | Malformed request body / invalid input (e.g. faucet claim with a bad address). |
| 401 | Missing/invalid `METRICS_TOKEN` bearer token on `/metrics`. |
| 403 | Request origin not in the CORS allowlist. |
| 404 | No matching route. |
| 405 | Unsupported HTTP method for an otherwise valid route. |
| 429 | Rate limit or faucet cooldown exceeded (see `Retry-After` header). |
| 502 | Upstream Stellar RPC / mint failure. |
| 503 | Readiness check failed, or the request exceeded `REQUEST_TIMEOUT_MS`. |

The implementation lives in `backend/src/problemJson.ts` (helper + `PROBLEM_TYPES`) and is
used by `backend/src/health.ts`, `backend/src/faucet.ts`, `backend/src/rateLimiter.ts`,
`backend/src/metrics.ts`, and `backend/src/requestTimeout.ts`.

---

## Governance Contract Errors

### Initialization errors (1–2)

#### `AlreadyInitialized` — code 1

| Field | Detail |
|-------|--------|
| **Trigger** | `initialize()` is called when `ContractState` is already `Ready`. |
| **Common causes** | Calling `initialize()` a second time on a deployed contract; running a setup script twice against the same contract ID. |
| **Client action** | Skip initialization. Query `get_config()` to confirm the contract is already set up and use the existing deployment. |

#### `NotInitialized` — code 2

| Field | Detail |
|-------|--------|
| **Trigger** | Any contract method is called before `initialize()` has succeeded. |
| **Common causes** | Pointing the frontend or scripts at a freshly deployed but un-initialized contract address. |
| **Client action** | Call `initialize()` with the correct admin, token, and configuration parameters before invoking any other method. |

---

### Proposal errors (10–21)

#### `ProposalNotFound` — code 10

| Field | Detail |
|-------|--------|
| **Trigger** | A proposal lookup is attempted with an ID that does not exist in storage. |
| **Common causes** | Off-by-one errors when paginating; using an ID that was never created; querying a stale local cache. |
| **Client action** | Call `proposal_count()` to find the valid ID range `[0, count)` and refresh the proposal list. |

**Code example — handling `ProposalNotFound` in the frontend:**

```typescript
import { SorobanClient, xdr } from "@stellar/stellar-sdk";

async function getProposal(contractId: string, proposalId: bigint) {
  try {
    const result = await client.invokeContractFunction({
      contractId,
      method: "get_proposal",
      args: [xdr.ScVal.scvU64(xdr.Uint64.fromString(proposalId.toString()))],
    });
    return result;
  } catch (err: any) {
    // ContractError code 10 → ProposalNotFound
    if (err?.code === 10) {
      console.error("Proposal not found. Refresh the proposal list.");
      // Re-fetch proposal_count and update the local list
    }
    throw err;
  }
}
```

#### `ProposalNotActive` — code 11

| Field | Detail |
|-------|--------|
| **Trigger** | An action that requires `ProposalState::Active` (vote, amend, cancel, finalize-retry) is called after the state has already transitioned. In particular, `finalise()` returns this error whenever the proposal state is not `Active` — including a second `finalise()` call on a proposal that is already `Passed`, `Rejected`, `Executed`, or `Cancelled`. |
| **Common causes** | Voting on an already-finalized or cancelled proposal; attempting to finalize an already-finalized proposal; double-finalising a proposal (e.g. a retried transaction that already landed, or two clients racing to finalise the same proposal). |
| **Client action** | Check `proposal.state` before submitting. Display a clear status badge (`Passed`, `Rejected`, `Executed`, or `Cancelled`) and disable action buttons accordingly. Before calling `finalise()`, fetch the proposal with `get_proposal(id)` and only submit when `state == Active`; treat a `ProposalNotActive` error on finalise as a no-op (the proposal is already finalised and no state was mutated). |

#### `ProposalNotPassed` — code 12

| Field | Detail |
|-------|--------|
| **Trigger** | `execute()` is called on a proposal that is not in `Passed` state. |
| **Common causes** | Executing a rejected or still-active proposal; calling `execute()` before `finalise()` has been called. |
| **Client action** | Call `finalise()` first, then check `proposal.state == "Passed"` before enabling the execute button. |

#### `InvalidTitle` — code 13

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` or `amend_proposal()` receives a title with length 0 or > 128 characters. |
| **Common causes** | Submitting a blank form field; pasting an overly long title from external sources. |
| **Client action** | Validate title length client-side (1–128 characters) before building the transaction. |

#### `InvalidDescription` — code 14

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` or `amend_proposal()` receives a description with length 0 or > 1 024 characters. |
| **Common causes** | Submitting an empty description; exceeding the limit with rich-text content. |
| **Client action** | Enforce a 1–1 024 character limit in the form and display a live character counter. |

#### `InvalidQuorum` — code 15

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` is called with `quorum <= 0`. |
| **Common causes** | Frontend sending `0` as quorum; integer truncation in serialization. |
| **Client action** | Ensure the quorum field is a positive integer. Use contract-level `get_config()` to surface the minimum quorum floor to users. |

#### `QuorumExceedsSupply` — code 16

| Field | Detail |
|-------|--------|
| **Trigger** | The requested quorum is larger than the current total token supply. |
| **Common causes** | Proposing a quorum value without first fetching the live total supply; supply decreasing after the form was loaded. |
| **Client action** | Fetch `total_supply()` from the token contract immediately before submitting and cap the quorum input at that value. |

#### `InvalidDurationRange` — code 17

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives a `duration` below 60 seconds or above 2 592 000 seconds (30 days). |
| **Common causes** | Sending milliseconds instead of seconds; typos in configuration files; test scripts using very short durations. |
| **Client action** | Convert user-facing days/hours to seconds before building the transaction and validate the range (60 s – 30 days). |

#### `InsufficientBalance` — code 18

| Field | Detail |
|-------|--------|
| **Trigger** | The proposer's governance token balance is below `min_proposal_balance` at proposal creation time. |
| **Common causes** | User lacks enough VOTE tokens to meet the proposal threshold; transferred tokens away just before submitting. |
| **Client action** | Show the required minimum balance alongside the user's current balance. Direct users to the faucet (testnet) or a DEX if balance is insufficient. |

#### `ProposalCooldown` — code 19

| Field | Detail |
|-------|--------|
| **Trigger** | A proposer tries to create a new proposal before the `proposal_cooldown` interval has elapsed since their last submission. |
| **Common causes** | Rapid consecutive proposal creation; multi-sig coordinators submitting duplicate transactions. |
| **Client action** | Compute `last_proposal_time + cooldown` and display a countdown timer to the user. Disable the submit button until the cooldown expires. |

#### `QuorumBelowFloor` — code 20

| Field | Detail |
|-------|--------|
| **Trigger** | The requested quorum is below the governance-configured minimum quorum floor (`min_quorum_bps`). |
| **Common causes** | Setting quorum too low relative to the configured minimum percentage of total supply. |
| **Client action** | Fetch `get_config()` to retrieve `min_quorum_bps` and calculate the floor as `total_supply * min_quorum_bps / 10_000`. Display this floor to the proposer. |

#### `ProposalsStillActive` — code 21

| Field | Detail |
|-------|--------|
| **Trigger** | A new proposal is submitted when the active proposal count has reached `max_active_proposals` (100 when configured as 0). Also returned by `update_voting_token()` while any proposal is active. |
| **Common causes** | Governance spam or misconfigured automated proposal bots; slow finalization on a high-activity network. |
| **Client action** | Display the current active proposal count and inform the user they must wait for active proposals to close before creating a new one. |

---

### Voting errors (22–29)

#### `VotingNotStarted` — code 22

| Field | Detail |
|-------|--------|
| **Trigger** | `cast_vote()` is called before `proposal.start_time` (i.e., before the current ledger timestamp reaches the proposal window). |
| **Common causes** | Voting immediately after proposal creation when start time is in the future; clock skew between client and chain. |
| **Client action** | Show a countdown to `proposal.start_time`. Disable the vote button until the window opens. |

#### `VotingPeriodEnded` — code 23

| Field | Detail |
|-------|--------|
| **Trigger** | `cast_vote()` or `retract_vote()` is called after `proposal.end_time`. |
| **Common causes** | Network congestion delaying transaction submission past the deadline; user idle on the page while the window closes. |
| **Client action** | Poll the current ledger timestamp and show a live countdown. Disable voting and prompt finalization once the window closes. |

**Code example — checking voting window before submitting:**

```typescript
async function canVote(proposal: Proposal): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000); // Unix seconds
  if (now < proposal.start_time) {
    console.warn(`Voting opens in ${proposal.start_time - now}s`);
    return false;
  }
  if (now > proposal.end_time) {
    console.warn("Voting period has ended");
    return false;
  }
  return true;
}
```

#### `VotingStillOpen` — code 24

| Field | Detail |
|-------|--------|
| **Trigger** | `finalise()` is called while the ledger timestamp is less than or equal to `proposal.end_time`. |
| **Common causes** | Finalizing before the voting period ends, even if quorum is already met; scripts that finalize immediately after creating a proposal; relying on a local clock that is ahead of the ledger. |
| **Resolution** | Read `end_time` with `get_proposal(proposal_id)`, wait until the ledger timestamp is strictly greater than it, then call `finalise()` again. Finalization is permissionless after that: any address can call it. |
| **Client action** | Gate the "Finalize" button behind a timestamp check. Only enable it after `proposal.end_time`. |

See also: [FAQ: Why am I getting VotingStillOpen when finalising?](./faq.md#why-am-i-getting-votingstillopen-when-finalising)

#### `AlreadyVoted` — code 25

| Field | Detail |
|-------|--------|
| **Trigger** | `cast_vote()` is called by an account that has already cast a vote on this proposal. |
| **Common causes** | Double-clicking the vote button; retrying a transaction that already landed. |
| **Client action** | Call `has_voted(proposal_id, voter)` before submitting. Show a "You have already voted" message and offer `change_vote()` or `retract_vote()` instead. |

#### `NoVotingPower` — code 26

| Field | Detail |
|-------|--------|
| **Trigger** | The voter held zero governance tokens at `proposal.snapshot_ledger`, or has delegated their voting power to another address. |
| **Common causes** | Voting from a wallet with no VOTE tokens; buying tokens after the proposal snapshot was taken; having delegated voting power via `set_delegation()`. |
| **Client action** | Check `balance_at(voter, snapshot_ledger)` and `get_delegation(voter)` before building the vote transaction. Inform the user of their snapshotted balance and whether they have an active delegation. |

**Code example — checking voting power before voting:**

```typescript
async function getVotingPower(
  tokenContractId: string,
  voter: string,
  snapshotLedger: number
): Promise<bigint> {
  // Returns 0 if the voter has delegated their power away
  const delegation = await tokenClient.getDelegation(voter);
  if (delegation !== null) {
    console.warn("Voting power delegated to", delegation);
    return 0n;
  }
  const balance = await tokenClient.balanceAt(voter, snapshotLedger);
  return balance;
}
```

#### `AdminVoteRestricted` — code 27

| Field | Detail |
|-------|--------|
| **Trigger** | The contract was initialized with `restrict_admin_vote = true` and the admin attempts to vote on a proposal they created. |
| **Common causes** | Admin submitting a proposal and then trying to vote on it from the same account; test scripts using the admin key for all operations. |
| **Client action** | Check `get_config().restrict_admin_vote` and `proposal.proposer` client-side. Warn admin users that they cannot vote on their own proposals. |

#### `VoteNotFound` — code 28

| Field | Detail |
|-------|--------|
| **Trigger** | `get_vote()`, `retract_vote()`, or `change_vote()` is called for an account that has not voted on the given proposal. |
| **Common causes** | Querying vote history for accounts that haven't participated; retrying a retraction that already succeeded. |
| **Client action** | Guard retract/change-vote actions behind `has_voted(proposal_id, voter) == true`. |

#### `VoteAlreadySame` — code 29

| Field | Detail |
|-------|--------|
| **Trigger** | `change_vote()` is called with the choice already recorded for the voter. A second `cast_vote()` returns `AlreadyVoted` (25) instead. |
| **Common causes** | Selecting the current option in a change-vote form; retrying a change that already landed. |
| **Client action** | Read `get_vote()` first and disable the option the voter has already chosen. |

---

### Admin and proposal input errors (30–39, 42–43)

#### `NotAdmin` — code 30

| Field | Detail |
|-------|--------|
| **Trigger** | An admin-only function (`execute`, `cancel`, `pause`, `update_quorum`, `propose_admin`, etc.) is called by a non-admin address. |
| **Common causes** | Using the wrong keypair; submitting an admin transaction from a regular user account. |
| **Client action** | Verify the caller address matches `get_config().admin` before building admin transactions. Show clear "Admin only" messaging in the UI. |

#### `InvalidNewAdmin` — code 31

| Field | Detail |
|-------|--------|
| **Trigger** | `propose_admin()` receives the all-zero Stellar address. |
| **Common causes** | A placeholder address left in a script. |
| **Client action** | Pass the real address of the new admin. Other mistyped addresses are not caught here; the transfer simply cannot be accepted, and can be cleared with `cancel_admin_transfer()`. |

#### `QuorumUpdateNotAllowed` — code 32

| Field | Detail |
|-------|--------|
| **Trigger** | `update_quorum()` is called outside the allowed window (the first 10% of the voting period, and never with less than one hour remaining). |
| **Common causes** | Attempting a quorum adjustment after significant voting has already occurred. |
| **Client action** | Only surface the update-quorum UI in the early phase of the voting window. |

#### `NoPendingAdmin` — code 33

| Field | Detail |
|-------|--------|
| **Trigger** | `accept_admin()` or `cancel_admin_transfer()` is called but no pending admin transfer is in progress. |
| **Common causes** | Calling `accept_admin()` without a prior `propose_admin()` call; double-accepting a transfer that already completed. |
| **Client action** | Check that a pending admin handoff is in progress before enabling the accept button. |

#### `NotPendingAdmin` — code 34

| Field | Detail |
|-------|--------|
| **Trigger** | An account other than the designated pending admin calls `accept_admin()`. |
| **Common causes** | Wrong account used to complete the two-step transfer; key rotation confusion in multi-sig setups. |
| **Client action** | Display the pending admin address from storage and instruct the correct account to complete the transfer. |

#### `NotProposer` — code 35

| Field | Detail |
|-------|--------|
| **Trigger** | `amend_proposal()` is called by an account other than the original proposer. |
| **Common causes** | Submitting an amendment from the wrong wallet; multi-sig coordinator using the wrong key. |
| **Client action** | Compare the caller's address against `proposal.proposer` before showing the amend UI. |

#### `VotesAlreadyCast` — code 36

| Field | Detail |
|-------|--------|
| **Trigger** | `amend_proposal()` is attempted on a proposal that already has at least one vote. |
| **Common causes** | Attempting to edit a proposal after community members have started voting. |
| **Client action** | Check `proposal.votes_yes + proposal.votes_no + proposal.votes_abstain == 0` before enabling amendment. |

#### `InvalidLink` — code 37

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives a `link` field with length 0 or > 256 characters. |
| **Common causes** | Passing an empty string as the optional link (omit it instead); using overly long URLs. |
| **Client action** | Pass `None` to omit the link. If providing one, validate it is a non-empty URL ≤ 256 characters. |

#### `InvalidChoice` — code 38

| Field | Detail |
|-------|--------|
| **Trigger** | Reserved for a `Vote::Choice` index that is not in `proposal.choices`. No contract path currently returns it. |
| **Common causes** | An option index taken from a stale or different proposal. |
| **Client action** | Read `proposal.choices` and check the index before submitting; do not rely on the contract to reject it. |

#### `TooFewChoices` — code 39

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives exactly one entry in `choices`. |
| **Common causes** | Submitting a multiple-choice form with only one option filled in. |
| **Client action** | Send at least two choices, or an empty list for a standard Yes/No/Abstain proposal. |

#### `TooManyChoices` — code 42

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives more than 10 entries in `choices`. |
| **Common causes** | No limit on the number of options in the form. |
| **Client action** | Limit the form to 10 choices. |

#### `InvalidChoiceLength` — code 43

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives a choice that is empty or longer than 64 bytes. |
| **Common causes** | A blank option row; a long label, or one using multi-byte characters. |
| **Client action** | Require each choice to be 1–64 bytes when UTF-8 encoded. |

---

### Contract state errors (40–41)

#### `ContractPaused` — code 40

| Field | Detail |
|-------|--------|
| **Trigger** | Any state-changing operation is attempted while the contract is paused. Also triggered automatically by the circuit breaker when a single voter's weight exceeds `concentration_threshold_bps`. |
| **Common causes** | Admin manually paused the contract for maintenance; a large token holder triggered the concentration circuit breaker. |
| **Client action** | Check `get_config().paused` on page load. Show a maintenance banner. For circuit-breaker pauses, display a message that admin review is required before voting resumes. |

#### `NotPaused` — code 41

| Field | Detail |
|-------|--------|
| **Trigger** | `unpause()` is called when the contract is already active (`paused == false`). |
| **Common causes** | Admin script calling `unpause()` more than once; idempotency issue in deployment automation. |
| **Client action** | Check `get_config().paused` before calling `unpause()`. |

---

### Arithmetic error (50)

#### `ArithmeticOverflow` — code 50

| Field | Detail |
|-------|--------|
| **Trigger** | A checked arithmetic operation (`checked_add`, `checked_mul`, etc.) overflows `i128::MAX`. |
| **Common causes** | Extremely large token supplies combined with high quorum values; malformed inputs. This is a defence-in-depth guard — under normal token supplies it should never trigger. |
| **Client action** | Treat as an unexpected internal error. Log it, display a generic "Something went wrong" message, and report the transaction hash to the protocol team. |

---

### Execution and treasury errors (60–62)

#### `ExecutionFailed` — code 60

| Field | Detail |
|-------|--------|
| **Trigger** | The on-chain treasury disbursement via `disburse()` fails during `execute()`. |
| **Common causes** | Treasury contract not deployed or paused; insufficient treasury balance for the requested disbursement; cross-contract invocation error. |
| **Client action** | Inspect the transaction's diagnostic events for the treasury sub-call failure. Resolve the treasury issue and retry `execute()`. |
| **Proposal state** | The proposal is moved to `ProposalState::ExecutionFailed` instead of being left in `Passed` (which would misleadingly suggest execution never ran) or `Executed` (which would misreport success). `execute()` accepts proposals in either `Passed` or `ExecutionFailed` state, so the admin can call `execute()` again after fixing the underlying issue — it will retry the disbursement and move to `Executed` on success. |

#### `InvalidTreasuryAmount` — code 61

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives a treasury action with `amount <= 0`. |
| **Common causes** | A blank amount sent as zero; a unit conversion that rounds down to zero. |
| **Client action** | Require a positive amount after converting to base units. |

#### `InvalidRecipient` — code 62

| Field | Detail |
|-------|--------|
| **Trigger** | `create_proposal()` receives a treasury action whose recipient is the all-zero Stellar address. |
| **Common causes** | A placeholder address left in a form or script. |
| **Client action** | Require a real recipient address and ask the proposer to confirm it. |

---

## Token Contract Errors

| Code | Name | Trigger | Common Cause | Client Action |
|------|------|---------|--------------|---------------|
| 1 | `AlreadyInitialized` | Token `initialize()` called again. | Setup script run twice. | Skip initialization. |
| 2 | `NotInitialized` | Token method called before `initialize()`. | Pointing at un-initialized contract. | Call `initialize()` first. |
| 10 | `NotAdmin` | Admin-only token function called by non-admin. | Wrong keypair. | Use the admin account. |
| 11 | `InvalidNewAdmin` | Invalid address passed to admin transfer. | Typo or wrong address type. | Validate with `StrKey.isValidEd25519PublicKey()`. |
| 20 | `InvalidAmount` | Zero or negative transfer amount. | UI allowing 0-value sends. | Enforce `amount > 0` client-side. |
| 21 | `InsufficientBalance` | Sender balance < transfer amount. | User has fewer tokens than requested. | Fetch balance before submitting. |
| 22 | `AllowanceExceeded` | `transfer_from()` amount exceeds the approved allowance, or the allowance has expired. | Allowance not increased before spending; allowance's `expiry_ledger` has passed. | Call `approve()` with sufficient allowance and a future `expiry_ledger` first. |
| 30 | `CannotDelegateSelf` | `delegate()` names the owner as the delegate. | Own address entered in the delegate field. | Enter a different address. |
| 31 | `AlreadyDelegating` | `delegate()` called while a delegation exists. | Trying to switch delegates in one step. | Call `undelegate()` first. |
| 32 | `NotDelegating` | `undelegate()` called with no delegation. | Retrying a removal that already landed. | Check `get_delegation()` first. |
| 33 | `DelegationCycle` | The chosen delegate already delegates to the owner. | Two holders delegating to each other. | Choose another delegate, or have them undelegate first. |
| 40 | `InvalidExpiry` | `approve()` receives an `expiry_ledger` at or before the current ledger. | A stale ledger number, or a timestamp used as a ledger. | Use a future ledger sequence. |
| 50 | `NoPendingAdmin` | Admin transfer accepted when none is pending. | Transfer never proposed or already completed. | Call `propose_admin()` first. |
| 51 | `NotPendingAdmin` | Admin transfer accepted by the wrong account. | Wrong wallet connected. | Use the proposed admin account. |
| 60 | `ContractPaused` | A pausable token operation is called while the token is paused, or `pause()` is called twice. | Token paused by the admin. | Wait for the admin to unpause. |
| 61 | `NotPaused` | `unpause()` called when the token is not paused. | Script run twice. | Check the paused state first. |

### Allowance expiry

`approve(owner, spender, amount, expiry_ledger: Option<u32>)` accepts an optional ledger sequence at which the allowance expires. When `expiry_ledger` is `Some(n)` and the current ledger sequence is greater than or equal to `n`, the allowance is treated as **zero**: `transfer_from()` fails with `AllowanceExceeded` (code 22) and `allowance()` reports `0`. Passing `None` creates an allowance with no expiry.

**Client action:** Always pass an explicit `expiry_ledger` (e.g. current ledger sequence + a bounded window) and re-approve before it lapses. Treat an expired allowance as no allowance at all.

---

## Frontend Error Mapping

`frontend/src/errors.ts` holds the user-facing text. `ERROR_MESSAGES` covers every governance
error and `TOKEN_ERROR_MESSAGES` covers the token errors that have user-facing text. Codes are
only unique within one contract, so pick the map by the contract that returned the error.

| Contract | Code | Name | Message |
|----------|------|------|---------|
| Governance | 1 | `AlreadyInitialized` | The contract has already been initialized and cannot be initialized again. |
| Governance | 2 | `NotInitialized` | The contract has not been initialized yet and is not ready for use. |
| Governance | 10 | `ProposalNotFound` | The requested proposal could not be found on-chain. |
| Governance | 11 | `ProposalNotActive` | The proposal is not currently in an active voting state. |
| Governance | 12 | `ProposalNotPassed` | The proposal did not pass and cannot be executed. |
| Governance | 13 | `InvalidTitle` | The proposal title is missing or exceeds the supported length. |
| Governance | 14 | `InvalidDescription` | The proposal description is missing or exceeds the supported length. |
| Governance | 15 | `InvalidQuorum` | The specified quorum is invalid for this proposal. |
| Governance | 16 | `QuorumExceedsSupply` | The quorum requirement is higher than the total token supply. |
| Governance | 17 | `InvalidDurationRange` | The voting duration is outside the allowed contract limits. |
| Governance | 18 | `InsufficientBalance` | The account balance is too low to create a proposal or perform a token action. |
| Governance | 19 | `ProposalCooldown` | The proposer is still in a cooldown period and cannot submit another proposal yet. |
| Governance | 20 | `QuorumBelowFloor` | The quorum is below the minimum this DAO allows. |
| Governance | 21 | `ProposalsStillActive` | Too many proposals are active, or active proposals block this change. |
| Governance | 22 | `VotingNotStarted` | Voting has not started for this proposal yet. |
| Governance | 23 | `VotingPeriodEnded` | The voting period has already ended for this proposal. |
| Governance | 24 | `VotingStillOpen` | The proposal voting period is still open and cannot be finalized yet. |
| Governance | 25 | `AlreadyVoted` | The voter has already voted on this proposal. |
| Governance | 26 | `NoVotingPower` | The account has no voting power for this proposal. |
| Governance | 27 | `AdminVoteRestricted` | The admin is not allowed to vote on their own proposals. |
| Governance | 28 | `VoteNotFound` | No vote record was found for the given voter and proposal. |
| Governance | 29 | `VoteAlreadySame` | The new vote is the same as the vote already recorded. |
| Governance | 30 | `NotAdmin` | The caller is not authorized as the admin for the contract action. |
| Governance | 31 | `InvalidNewAdmin` | The new admin address provided is invalid. |
| Governance | 32 | `QuorumUpdateNotAllowed` | The quorum can no longer be changed for this proposal. |
| Governance | 33 | `NoPendingAdmin` | There is no admin transfer waiting to be completed. |
| Governance | 34 | `NotPendingAdmin` | This account is not the proposed new admin. |
| Governance | 35 | `NotProposer` | Only the original proposer can amend this proposal. |
| Governance | 36 | `VotesAlreadyCast` | The proposal can no longer be amended because voting has begun. |
| Governance | 37 | `InvalidLink` | The proposal link is empty or too long. |
| Governance | 38 | `InvalidChoice` | The selected voting option is not valid for this proposal. |
| Governance | 39 | `TooFewChoices` | A multiple-choice proposal needs at least two options. |
| Governance | 40 | `ContractPaused` | The contract is currently paused and cannot perform this action. |
| Governance | 41 | `NotPaused` | The contract is not paused and cannot be unpaused. |
| Governance | 42 | `TooManyChoices` | The proposal has too many voting options. |
| Governance | 43 | `InvalidChoiceLength` | A voting option is empty or too long. |
| Governance | 50 | `ArithmeticOverflow` | An arithmetic operation exceeded the contract’s safe numeric range. |
| Governance | 60 | `ExecutionFailed` | The treasury payment for this proposal failed. |
| Governance | 61 | `InvalidTreasuryAmount` | The treasury payment amount is not valid. |
| Governance | 62 | `InvalidRecipient` | The treasury payment recipient is not valid. |
| Token | 20 | `InvalidAmount` | The token transfer amount is invalid or non-positive. |
| Token | 22 | `AllowanceExceeded` | The spender’s allowance is insufficient for the requested transfer. |

CI runs `node scripts/check_error_docs.js`, which fails if a variant or code in either
contract's `types.rs` is missing from, or differs from, this document or `errors.ts`.

---

## Related Docs

- [Contract API Reference](./api/)
- [README](../README.md)
- [Proposal Lifecycle](./lifecycle.md)
- [Events Reference](./events.md)

//! CosmosVote Governance Contract
//! CosmosVote Governance Contract
//! Manages the full proposal lifecycle: creation, voting, finalization,
//! execution, and cancellation. Enforces quorum, prevents double-voting,
//! and emits on-chain events for every state transition.
//!
//! # Soroban gotchas
//!
//! Before modifying this contract, review `docs/soroban-gotchas.md` for the
//! top Soroban-specific development pitfalls (storage TTL expiry, instruction
//! budget limits, `no_std` constraints, and WASM size limits).
//! .

#![no_std]

mod events;
mod storage;
mod types;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// Minimum seconds remaining in the voting period required to update quorum.
/// Prevents last-minute quorum manipulation within 1 hour of finalization.
const QUORUM_TIMELOCK_SECS: u64 = 3_600;

#[cfg(test)]
mod test;
#[cfg(test)]
mod test_helpers;
#[cfg(test)]
mod prop_tests;
#[cfg(test)]
mod fuzz_tests;
#[cfg(test)]
mod benchmarks;
#[cfg(test)]
mod event_tests;
#[cfg(test)]
mod cross_contract_tests;
#[cfg(test)]
mod validation_tests;
#[cfg(test)]
mod voter_cap_tests;
#[cfg(test)]
mod error_coverage_tests;
#[cfg(test)]
mod quorum_tests;
#[cfg(test)]
mod regression_tests;

use soroban_sdk::{contract, contractimpl, panic_with_error, Address, BytesN, Env, String, Vec};

use events::GovernanceEvents;
use storage::GovernanceStorage;
use types::{ContractState, GovernanceConfig, Proposal, ProposalState, TreasuryAction, VoteRecord};

pub use types::{ContractError, Vote};

// ---------------------------------------------------------------------------
// Token interface (cross-contract call)
// ---------------------------------------------------------------------------
//
// Reentrancy review (issue #562): all `TokenClient` calls in this contract
// (`total_supply`, `balance`, `balance_at`, `get_delegation`) are read-only
// views. They are invoked during validation, before any governance state is
// written, and cannot mutate governance storage even if the token contract
// were malicious. Soroban also forbids re-entrancy into a contract that is
// currently executing, so a callback into governance from the token contract
// would be rejected by the host. No additional guards are required here.

mod token_interface {
    use soroban_sdk::{contractclient, Address, Env, Vec};

    #[contractclient(name = "TokenClient")]
    pub trait TokenInterface {
        fn balance(env: Env, owner: Address) -> i128;
        fn balance_at(env: Env, owner: Address, ledger: u64) -> i128;
        fn total_supply(env: Env) -> i128;
        fn get_delegation(env: Env, owner: Address) -> Option<Address>;
        fn get_delegators(env: Env, delegate: Address) -> Vec<Address>;
        fn get_delegated_weight(env: Env, voter: Address, delegators: Vec<Address>) -> i128;
    }
}

pub(crate) use token_interface::TokenClient;

// ---------------------------------------------------------------------------
// Treasury interface (cross-contract call)
// ---------------------------------------------------------------------------
//
// Reentrancy review (issue #562): `disburse` is the only state-changing
// cross-contract call made by governance. It is invoked from `execute()`
// strictly after the proposal has been persisted as `Executed`
// (checks-effects-interactions), so a re-entrant `execute()` would fail the
// `ProposalNotPassed` guard. Soroban's host additionally prevents a contract
// from being re-entered while it is on the call stack. See `AUDIT.md`.

mod treasury_interface {
    use soroban_sdk::{contractclient, Env};
    use crate::types::TreasuryAction;

    #[contractclient(name = "TreasuryClient")]
    pub trait TreasuryInterface {
        fn disburse(env: Env, action: TreasuryAction);
    }
}

use treasury_interface::TreasuryClient;

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct GovernanceContract;

#[contractimpl]
impl GovernanceContract {
    /// Maximum number of unique voters per proposal.
    ///
    /// A single `cast_vote` transaction is bounded by Soroban's per-transaction
    /// resource limits (CPU instructions, ledger reads/writes). The per-vote cost
    /// is ~5 000 000 instructions and ~4 ledger reads/writes. With a per-tx limit
    /// of 100 000 000 instructions and 40 reads, a single vote comfortably fits.
    ///
    /// However, if `finalise()` or any future extension were to iterate over all
    /// voters in bulk, the cost would scale linearly. `MAX_VOTER_COUNT` caps the
    /// voter roll at 10 000 to ensure any such extension stays within a safe
    /// instruction budget. See `docs/gas-budgeting.md` for measurements.
    pub const MAX_VOTER_COUNT: u32 = 10_000;

    /// Default maximum number of simultaneously active proposals.
    ///
    /// Used when the limit configured at initialization is `0`. Caps the number
    /// of proposals in `Active` state to bound storage growth and keep read
    /// performance predictable.
    pub const MAX_ACTIVE_PROPOSALS: u32 = 100;

    /// Maximum number of choices allowed in a multi-choice proposal.
    pub const MAX_CHOICES: u32 = 10;

    /// Maximum length (in bytes) of a single choice string.
    pub const MAX_CHOICE_LEN: u32 = 64;

    // -----------------------------------------------------------------------
    // Initialization
    // -----------------------------------------------------------------------

    /// Initialize the governance contract.
    ///
    /// * `admin`                       – privileged address (execute / cancel / pause)
    /// * `voting_token`                – SEP-41 governance token address
    /// * `min_proposal_balance`        – minimum token balance to create proposals (0 = none)
    /// * `proposal_cooldown`           – seconds between proposals per address (0 = none)
    /// * `min_quorum_bps`              – minimum quorum floor in basis points (100 = 1%)
    /// * `restrict_admin_vote`         – if true, admin cannot vote on own proposals
    /// * `treasury`                    – optional treasury contract address
    /// * `concentration_threshold_bps` – circuit breaker threshold in basis points
    ///                                   (e.g. 5000 = 50%). 0 disables the circuit breaker.
    /// * `max_active_proposals`        – maximum number of simultaneously active
    ///                                   proposals (0 = default `MAX_ACTIVE_PROPOSALS`).
    pub fn initialize(
        env: Env,
        admin: Address,
        voting_token: Address,
        min_proposal_balance: i128,
        proposal_cooldown: u64,
        min_quorum_bps: u32,
        restrict_admin_vote: bool,
        treasury: Option<Address>,
        concentration_threshold_bps: u32,
        max_active_proposals: u32,
    ) -> Result<(), ContractError> {
        if GovernanceStorage::contract_state(&env) != ContractState::Uninitialized {
            return Err(ContractError::AlreadyInitialized);
        }

        GovernanceStorage::set_admin(&env, &admin);
        GovernanceStorage::set_voting_token(&env, &voting_token);
        if let Some(t) = &treasury {
            GovernanceStorage::set_treasury_contract(&env, t);
        }
        GovernanceStorage::set_proposal_count(&env, 0);
        GovernanceStorage::set_min_proposal_balance(&env, min_proposal_balance);
        GovernanceStorage::set_proposal_cooldown(&env, proposal_cooldown);
        GovernanceStorage::set_min_quorum_bps(&env, min_quorum_bps);
        GovernanceStorage::set_restrict_admin_vote(&env, restrict_admin_vote);
        GovernanceStorage::set_paused(&env, false);
        GovernanceStorage::set_contract_state(&env, ContractState::Ready);
        GovernanceStorage::set_version(&env, (1, 0, 0));
        GovernanceStorage::set_concentration_threshold_bps(&env, concentration_threshold_bps);
        GovernanceStorage::set_max_active_proposals(&env, max_active_proposals);

        GovernanceEvents::initialized(&env, &admin, &voting_token);
        Ok(())
    }

    /// Retrieve the current governance configuration.
    ///
    /// Returns all current governance parameters: admin, voting token,
    /// minimum proposal balance, proposal cooldown, admin vote restriction
    /// flag, and paused state.
    pub fn get_config(env: Env) -> GovernanceConfig {
        GovernanceConfig {
            admin: GovernanceStorage::admin(&env),
            voting_token: GovernanceStorage::voting_token(&env),
            min_proposal_balance: GovernanceStorage::min_proposal_balance(&env),
            proposal_cooldown: GovernanceStorage::proposal_cooldown(&env),
            restrict_admin_vote: GovernanceStorage::restrict_admin_vote(&env),
            paused: GovernanceStorage::paused(&env),
        }
    }

    // -----------------------------------------------------------------------
    // Proposal management
    // -----------------------------------------------------------------------

    /// Create a new governance proposal.
    ///
    /// Returns the new proposal ID.
    pub fn create_proposal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        quorum: i128,
        duration: u64,
        link: Option<String>,
        treasury_action: Option<TreasuryAction>,
        choices: Vec<String>,
    ) -> Result<u64, ContractError> {
        proposer.require_auth();
        Self::assert_ready(&env)?;

        // Validate inputs
        if title.len() == 0 || title.len() > 128 {
            return Err(ContractError::InvalidTitle);
        }
        if description.len() == 0 || description.len() > 1024 {
            return Err(ContractError::InvalidDescription);
        }
        if let Some(ref l) = link {
            if l.len() == 0 || l.len() > 256 {
                return Err(ContractError::InvalidLink);
            }
        }
        if quorum <= 0 {
            return Err(ContractError::InvalidQuorum);
        }
        if duration < 60 || duration > 2_592_000 {
            return Err(ContractError::InvalidDurationRange);
        }

        // Multi-choice validation (issue #448)
        if !choices.is_empty() {
            if choices.len() < 2 {
                return Err(ContractError::TooFewChoices);
            }
            if choices.len() > Self::MAX_CHOICES {
                return Err(ContractError::TooManyChoices);
            }
            for i in 0..choices.len() {
                let choice = choices.get(i).unwrap();
                if choice.len() == 0 || choice.len() > Self::MAX_CHOICE_LEN {
                    return Err(ContractError::InvalidChoiceLength);
                }
            }
        }

        // Global rate limit: configurable max active proposals (issue #447)
        let max_active = GovernanceStorage::max_active_proposals(&env);
        let max_active = if max_active == 0 { Self::MAX_ACTIVE_PROPOSALS } else { max_active };
        let active_count = GovernanceStorage::active_proposal_count(&env);
        if active_count >= max_active {
            return Err(ContractError::ProposalsStillActive);
        }

        let token = GovernanceStorage::voting_token(&env);
        let token_client = TokenClient::new(&env, &token);
        let total_supply = token_client.total_supply();

        if quorum > total_supply {
            return Err(ContractError::QuorumExceedsSupply);
        }

        // Quorum floor check
        let min_quorum_bps = GovernanceStorage::min_quorum_bps(&env);
        if min_quorum_bps > 0 {
            let floor = total_supply
                .checked_mul(min_quorum_bps as i128)
                .and_then(|v| v.checked_div(10_000))
                .ok_or(ContractError::ArithmeticOverflow)?;
            
            if quorum < floor {
                return Err(ContractError::QuorumBelowFloor);
            }
        }

        // Balance check
        let min_balance = GovernanceStorage::min_proposal_balance(&env);
        if min_balance > 0 {
            let bal = token_client.balance(&proposer);
            if bal < min_balance {
                return Err(ContractError::InsufficientBalance);
            }
        }

        // Cooldown check
        let cooldown = GovernanceStorage::proposal_cooldown(&env);
        if cooldown > 0 {
            let now = env.ledger().timestamp();
            if let Some(last) = GovernanceStorage::last_proposal_time(&env, &proposer) {
                if now < last + cooldown {
                    return Err(ContractError::ProposalCooldown);
                }
            }
        }

        // Validate treasury action amount is non-zero (issue #68)
        if let Some(ref action) = treasury_action {
            if action.amount <= 0 {
                return Err(ContractError::InvalidTreasuryAmount);
            }
            // Validate treasury recipient is not the zero address (issue #458)
            Self::assert_valid_recipient(&env, &action.recipient)?;
        }

        let now = env.ledger().timestamp();
        let snapshot_ledger = env.ledger().sequence();
        let id = GovernanceStorage::proposal_count(&env);
        let proposal = Proposal {
            id,
            proposer: proposer.clone(),
            title: title.clone(),
            description: description.clone(),
            link,
            votes_yes: 0,
            votes_no: 0,
            votes_abstain: 0,
            quorum,
            start_time: now,
            end_time: now + duration,
            state: ProposalState::Active,
            snapshot_ledger,
            voter_count: 0,
            treasury_action: match treasury_action {
                Some(a) => Vec::from_array(&env, [a]),
                None => Vec::new(&env),
            },
            choices,
            winning_choice: None,
            cancellation_reason: None,
        };

        // All token cross-contract reads above are view-only and complete
        // before any governance state is written (checks-effects-interactions).
        GovernanceStorage::set_proposal(&env, id, &proposal);
        GovernanceStorage::set_proposal_count(&env, id + 1);
        GovernanceStorage::set_active_proposal_count(&env, active_count + 1);
        GovernanceStorage::set_last_proposal_time(&env, &proposer, now);

        GovernanceEvents::proposal_created(&env, id, &proposer, &title, quorum, now + duration);
        Ok(id)
    }

    /// Retrieve a proposal by ID.
    pub fn get_proposal(env: Env, proposal_id: u64) -> Result<Proposal, ContractError> {
        GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)
    }

    /// Total number of proposals created.
    ///
    /// Returns the current `ProposalCount` from instance storage. Defaults to
    /// 0 when no proposals have been created yet.
    pub fn proposal_count(env: Env) -> u64 {
        GovernanceStorage::proposal_count(&env)
    }

    /// Paginated list of proposals.
    pub fn get_proposals(env: Env, from_id: u64, limit: u32) -> Vec<Proposal> {
        let count = GovernanceStorage::proposal_count(&env);
        let limit = if limit > 20 { 20 } else { limit };
        let mut proposals = Vec::new(&env);

        let end = (from_id + limit as u64).min(count);
        for id in from_id..end {
            if let Some(proposal) = GovernanceStorage::proposal(&env, id) {
                proposals.push_back(proposal);
            }
        }
        proposals
    }

    /// Paginated list of proposals filtered by state.
    pub fn get_proposals_by_state(
        env: Env,
        state: ProposalState,
        from_id: u64,
        limit: u32,
    ) -> Vec<Proposal> {
        let count = GovernanceStorage::proposal_count(&env);
        let limit = if limit > 20 { 20 } else { limit };
        let mut proposals = Vec::new(&env);

        let mut current_id = from_id;
        while proposals.len() < limit && current_id < count {
            if let Some(proposal) = GovernanceStorage::proposal(&env, current_id) {
                if proposal.state == state {
                    proposals.push_back(proposal);
                }
            }
            current_id += 1;
        }
        proposals
    }

    /// Amend the title and description of an active proposal before any votes are cast.
    /// Only callable by the original proposer.
    pub fn amend_proposal(
        env: Env,
        proposer: Address,
        proposal_id: u64,
        new_title: String,
        new_description: String,
    ) -> Result<(), ContractError> {
        proposer.require_auth();
        Self::assert_ready(&env)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.proposer != proposer {
            return Err(ContractError::NotProposer);
        }

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let total_votes = proposal.votes_yes
            .checked_add(proposal.votes_no)
            .and_then(|v| v.checked_add(proposal.votes_abstain))
            .ok_or(ContractError::ArithmeticOverflow)?;

        if total_votes > 0 {
            return Err(ContractError::VotesAlreadyCast);
        }

        if new_title.len() == 0 || new_title.len() > 128 {
            return Err(ContractError::InvalidTitle);
        }
        if new_description.len() == 0 || new_description.len() > 1024 {
            return Err(ContractError::InvalidDescription);
        }

        let old_title = proposal.title.clone();
        let old_description = proposal.description.clone();
        proposal.title = new_title.clone();
        proposal.description = new_description.clone();
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);

        GovernanceEvents::proposal_amended(
            &env,
            proposal_id,
            &proposer,
            &old_title,
            &new_title,
            &old_description,
            &new_description,
        );
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Voting
    // -----------------------------------------------------------------------

    /// Cast a vote on an active proposal.
    ///
    /// **Vote changes are not supported.** Once a vote has been recorded for a
    /// voter on a proposal, calling `cast_vote` again returns
    /// `ContractError::AlreadyVoted`. To alter a vote, use `retract_vote`
    /// followed by a fresh `cast_vote`, or use `change_vote` (which rejects
    /// no-op changes with `ContractError::VoteAlreadySame`, error 29).
    pub fn cast_vote(
        env: Env,
        voter: Address,
        proposal_id: u64,
        vote: Vote,
    ) -> Result<(), ContractError> {
        voter.require_auth();
        Self::assert_ready(&env)?;

        // Fail-fast ordering: the cheapest guards run first so that invalid or
        // duplicate votes abort before any cross-contract (token) reads are
        // performed. The proposal is read exactly once and reused below.
        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let now = env.ledger().timestamp();
        if now < proposal.start_time {
            return Err(ContractError::VotingNotStarted);
        }
        if now > proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }

        // Cheap persistent-flag guard: reject double-votes before touching the
        // token contract (delegation / balance / supply reads).
        if GovernanceStorage::has_voted(&env, proposal_id, &voter) {
            return Err(ContractError::AlreadyVoted);
        }

        // Admin vote restriction: when enabled, prevent the admin from voting
        // on proposals that *they created* but allow the admin to vote on
        // proposals created by others. This avoids absolute admin lockout
        // while still preventing self-voting on owned proposals.
        if GovernanceStorage::restrict_admin_vote(&env) {
            let admin = GovernanceStorage::admin(&env);
            if voter == admin && proposal.proposer == admin {
                GovernanceEvents::admin_vote_restricted(&env, proposal_id, &admin, &proposal.proposer);
                return Err(ContractError::AdminVoteRestricted);
            }
        }

        // Reentrancy review (issue #562): the token calls below are read-only
        // views and all governance state writes happen after them, so no
        // re-entrancy guard is needed.
        let token = GovernanceStorage::voting_token(&env);
        let token_client = TokenClient::new(&env, &token);

        // If the voter has delegated their power away, they cannot vote directly.
        // Their delegate will vote with the accumulated weight.
        if token_client.get_delegation(&voter).is_some() {
            return Err(ContractError::NoVotingPower);
        }

        // Vote weight is fixed at proposal creation: use the voter's balance
        // at the proposal's snapshot ledger so tokens acquired after creation
        // (or sold before voting) do not affect the outcome.
        let weight = token_client.balance_at(&voter, proposal.snapshot_ledger);
        if weight <= 0 {
            return Err(ContractError::NoVotingPower);
        }

        // -----------------------------------------------------------------------
        // Circuit breaker: concentration check
        //
        // If a concentration_threshold_bps > 0 is set at initialization and
        // the voter's weight exceeds that fraction of total supply, emit a
        // `concentration_alert` event and pause the contract to require explicit
        // admin review before voting continues.
        //
        // A threshold of 0 disables the circuit breaker entirely.
        // -----------------------------------------------------------------------
        let threshold_bps = GovernanceStorage::concentration_threshold_bps(&env);
        if threshold_bps > 0 {
            let total_supply = token_client.total_supply();
            // weight / total_supply > threshold_bps / 10_000
            // ⟺  weight * 10_000 > threshold_bps * total_supply
            let lhs = weight.checked_mul(10_000).ok_or(ContractError::ArithmeticOverflow)?;
            let rhs = (threshold_bps as i128)
                .checked_mul(total_supply)
                .ok_or(ContractError::ArithmeticOverflow)?;
            if lhs > rhs {
                GovernanceEvents::concentration_alert(
                    &env,
                    proposal_id,
                    &voter,
                    weight,
                    total_supply,
                    threshold_bps,
                );
                // Auto-pause: require explicit admin unpause for review.
                GovernanceStorage::set_paused(&env, true);
                return Err(ContractError::ContractPaused);
            }
        }

        // Overflow is theoretically impossible: each voter's weight comes from their token
        // balance, and the sum of all balances equals total_supply which is bounded by
        // i128::MAX (170_141_183_460_469_231_731_687_303_715_884_105_727). The token contract
        // enforces this via checked_add on mint, so total votes can never exceed total_supply.
        // checked_add is retained as a defence-in-depth guard.
        match &vote {
            Vote::Yes => proposal.votes_yes = proposal.votes_yes.checked_add(weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::No => proposal.votes_no = proposal.votes_no.checked_add(weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::Abstain => proposal.votes_abstain = proposal.votes_abstain.checked_add(weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::Choice(idx) => {
                let current = GovernanceStorage::choice_votes(&env, proposal_id, *idx);
                let updated = current.checked_add(weight)
                    .ok_or(ContractError::ArithmeticOverflow)?;
                GovernanceStorage::set_choice_votes(&env, proposal_id, *idx, updated);
            }
        }

        GovernanceStorage::set_has_voted(&env, proposal_id, &voter, true);
        GovernanceStorage::set_vote_record(&env, proposal_id, &voter, &VoteRecord { vote: vote.clone(), weight });

        // Enforce the voter cap before incrementing.
        // cast_vote costs ~5 M instructions and ~4 ledger reads/writes.
        // Capping at MAX_VOTER_COUNT keeps any future bulk operation in finalise
        // within Soroban's per-tx resource limits (see docs/gas-budgeting.md).
        if proposal.voter_count >= Self::MAX_VOTER_COUNT {
            return Err(ContractError::MaxVotersReached);
        }

        proposal.voter_count += 1;
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);
        GovernanceStorage::bump_proposal_ttl(&env, proposal_id, proposal.end_time);

        GovernanceEvents::vote_cast(&env, proposal_id, &voter, &vote, weight);
        Ok(())
    }

    /// Returns true if the voter has already voted on this proposal.
    pub fn has_voted(env: Env, proposal_id: u64, voter: Address) -> bool {
        GovernanceStorage::has_voted(&env, proposal_id, &voter)
    }

    /// Retrieve the vote record for a voter on a proposal.
    pub fn get_vote(
        env: Env,
        proposal_id: u64,
        voter: Address,
    ) -> Result<VoteRecord, ContractError> {
        GovernanceStorage::vote_record(&env, proposal_id, &voter)
            .ok_or(ContractError::VoteNotFound)
    }

    /// Retrieve the vote record for a voter on a proposal, if any.
    ///
    /// Returns `None` when the voter has not voted on the proposal.
    pub fn get_vote_record(
        env: Env,
        proposal_id: u64,
        voter: Address,
    ) -> Option<VoteRecord> {
        GovernanceStorage::vote_record(&env, proposal_id, &voter)
    }

    /// Retract a previously cast vote on an active proposal.
    pub fn retract_vote(env: Env, voter: Address, proposal_id: u64) -> Result<(), ContractError> {
        voter.require_auth();
        Self::assert_ready(&env)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        let now = env.ledger().timestamp();
        if now > proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }
        if !GovernanceStorage::has_voted(&env, proposal_id, &voter) {
            return Err(ContractError::VoteNotFound);
        }

        let record = GovernanceStorage::vote_record(&env, proposal_id, &voter)
            .ok_or(ContractError::VoteNotFound)?;

        match record.vote {
            Vote::Yes => proposal.votes_yes -= record.weight,
            Vote::No => proposal.votes_no -= record.weight,
            Vote::Abstain => proposal.votes_abstain -= record.weight,
            Vote::Choice(idx) => {
                let current = GovernanceStorage::choice_votes(&env, proposal_id, idx);
                GovernanceStorage::set_choice_votes(&env, proposal_id, idx, current - record.weight);
            }
        }

        GovernanceStorage::set_has_voted(&env, proposal_id, &voter, false);
        env.storage().persistent().remove(&storage::PersistentKey::VoteRecord(proposal_id, voter.clone()));
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);

        GovernanceEvents::vote_retracted(&env, proposal_id, &voter, record.weight);
        Ok(())
    }

    /// Change a previously cast vote on an active proposal.
    ///
    /// Vote changes are supported only through this entrypoint. Attempting to
    /// change a vote to the value already recorded is a no-op and is rejected
    /// with `ContractError::VoteAlreadySame` (error 29). See `docs/errors.md`.
    pub fn change_vote(
        env: Env,
        voter: Address,
        proposal_id: u64,
        new_vote: Vote,
    ) -> Result<(), ContractError> {
        voter.require_auth();
        Self::assert_ready(&env)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        let now = env.ledger().timestamp();
        if now > proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }
        if !GovernanceStorage::has_voted(&env, proposal_id, &voter) {
            return Err(ContractError::VoteNotFound);
        }

        let record = GovernanceStorage::vote_record(&env, proposal_id, &voter)
            .ok_or(ContractError::VoteNotFound)?;

        // Re-casting the same vote is not a supported change; surface it
        // explicitly so callers can distinguish it from a successful update.
        if record.vote == new_vote {
            return Err(ContractError::VoteAlreadySame);
        }

        match record.vote {
            Vote::Yes => proposal.votes_yes -= record.weight,
            Vote::No => proposal.votes_no -= record.weight,
            Vote::Abstain => proposal.votes_abstain -= record.weight,
            Vote::Choice(idx) => {
                let current = GovernanceStorage::choice_votes(&env, proposal_id, idx);
                GovernanceStorage::set_choice_votes(&env, proposal_id, idx, current - record.weight);
            }
        }
        match new_vote {
            Vote::Yes => proposal.votes_yes = proposal.votes_yes.checked_add(record.weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::No => proposal.votes_no = proposal.votes_no.checked_add(record.weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::Abstain => proposal.votes_abstain = proposal.votes_abstain.checked_add(record.weight)
                .ok_or(ContractError::ArithmeticOverflow)?,
            Vote::Choice(idx) => {
                let current = GovernanceStorage::choice_votes(&env, proposal_id, idx);
                let updated = current.checked_add(record.weight)
                    .ok_or(ContractError::ArithmeticOverflow)?;
                GovernanceStorage::set_choice_votes(&env, proposal_id, idx, updated);
            }
        }

        let old_vote = record.vote.clone();
        GovernanceStorage::set_vote_record(&env, proposal_id, &voter, &VoteRecord { vote: new_vote.clone(), weight: record.weight });
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);

        GovernanceEvents::vote_changed(&env, proposal_id, &voter, &old_vote, &new_vote, record.weight);
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Finalization & execution
    // -----------------------------------------------------------------------

    /// Finalize a proposal after its voting period ends.
    ///
    /// This function is permissionless — anyone may call it. It is safe against
    /// spam because the `ProposalNotActive` guard makes every call after the
    /// first a cheap no-op: the proposal state is read, the non-`Active` branch
    /// is taken, and `Err(ProposalNotActive)` is returned without writing any
    /// storage. No state corruption is possible.
    ///
    /// **Idempotency guarantee:** only the *first* successful call transitions
    /// the proposal to `Passed` or `Rejected` and emits the `proposal_finalized`
    /// event. Subsequent calls return `Err(ProposalNotActive)` immediately.
    pub fn finalise(env: Env, proposal_id: u64) -> Result<(), ContractError> {
        Self::assert_ready(&env)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        // Guard against double-finalise: only an Active proposal may be
        // finalised. Any other state (Passed, Rejected, Executed, Cancelled)
        // returns ProposalNotActive before any state mutation occurs.
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let now = env.ledger().timestamp();
        if now <= proposal.end_time {
            return Err(ContractError::VotingStillOpen);
        }

        let total_votes = proposal.votes_yes
            .checked_add(proposal.votes_no)
            .and_then(|v| v.checked_add(proposal.votes_abstain))
            .ok_or(ContractError::ArithmeticOverflow)?;

        if !proposal.choices.is_empty() {
            // Multi-choice: votes_yes holds total participation weight.
            let total_participation = proposal.votes_yes;
            if total_participation >= proposal.quorum {
                // Find choice with maximum votes (first-past-the-post).
                let mut best_index: u32 = 0;
                let mut best_weight: i128 = GovernanceStorage::choice_votes(&env, proposal_id, 0);
                for i in 1..proposal.choices.len() {
                    let w = GovernanceStorage::choice_votes(&env, proposal_id, i);
                    if w > best_weight {
                        best_weight = w;
                        best_index = i;
                    }
                }
                proposal.winning_choice = Some(best_index);
                proposal.state = ProposalState::Passed;
            } else {
                proposal.state = ProposalState::Rejected;
            }
        } else {
            let passed = total_votes >= proposal.quorum && proposal.votes_yes > proposal.votes_no;
            proposal.state = if passed { ProposalState::Passed } else { ProposalState::Rejected };
        }

        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);
        GovernanceStorage::bump_proposal_ttl(&env, proposal_id, proposal.end_time);
        let active_count = GovernanceStorage::active_proposal_count(&env);
        if active_count > 0 {
            GovernanceStorage::set_active_proposal_count(&env, active_count - 1);
        }
        GovernanceEvents::proposal_finalized(&env, proposal_id, &proposal.state);
        Ok(())
    }

    /// Execute a passed proposal. Admin only.
    ///
    /// # Reentrancy review (issue #562)
    ///
    /// This is the only governance entrypoint that performs a state-changing
    /// cross-contract call (`TreasuryClient::disburse`). The call is ordered
    /// checks-effects-interactions: the proposal is moved to `Executed` and
    /// persisted *before* the treasury is invoked, so a re-entrant call back
    /// into governance (e.g. a malicious treasury calling `execute()` again)
    /// observes `state == Executed` and is rejected with `ProposalNotPassed`.
    /// Soroban additionally forbids re-entrancy into a contract that is
    /// currently on the call stack, so this is defence in depth. If the
    /// treasury call fails, the proposal is rolled back to `ExecutionFailed`
    /// so the admin can retry once the underlying issue is resolved.
    pub fn execute(env: Env, admin: Address, proposal_id: u64) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Passed && proposal.state != ProposalState::ExecutionFailed {
            return Err(ContractError::ProposalNotPassed);
        }

        // Checks-effects-interactions: mark the proposal as executed and
        // persist it BEFORE any external call. This prevents a re-entrant
        // `execute()` from observing a still-`Passed` proposal and disbursing
        // twice.
        proposal.state = ProposalState::Executed;
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);

        // Invoke treasury disbursement if a payload is attached. A failed
        // cross-contract call leaves the proposal in `ExecutionFailed` rather
        // than `Passed`, so state stays consistent and the admin can retry
        // `execute()` once the underlying issue (e.g. insufficient treasury
        // balance) is resolved.
        if let Some(action) = proposal.treasury_action.get(0) {
            if let Some(treasury_addr) = GovernanceStorage::treasury_contract(&env) {
                let treasury = TreasuryClient::new(&env, &treasury_addr);
                if treasury.try_disburse(&action).is_err() {
                    proposal.state = ProposalState::ExecutionFailed;
                    GovernanceStorage::set_proposal(&env, proposal_id, &proposal);
                    GovernanceEvents::proposal_finalized(&env, proposal_id, &proposal.state);
                    return Err(ContractError::ExecutionFailed);
                }
            }
        }

        GovernanceEvents::proposal_executed(&env, proposal_id, &admin);
        Ok(())
    }

    /// Cancel an active proposal. Admin only.
    ///
    /// The optional `reason` is persisted on the proposal and included in the
    /// emitted `ProposalCancelled` event so off-chain indexers retain it.
    pub fn cancel(
        env: Env,
        admin: Address,
        proposal_id: u64,
        reason: Option<String>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        proposal.state = ProposalState::Cancelled;
        proposal.cancellation_reason = reason.clone();
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);
        let active_count = GovernanceStorage::active_proposal_count(&env);
        if active_count > 0 {
            GovernanceStorage::set_active_proposal_count(&env, active_count - 1);
        }
        GovernanceEvents::proposal_cancelled(
            &env,
            proposal_id,
            &admin,
            proposal.voter_count,
            &reason,
        );
        Ok(())
    }

    /// Upgrade the governance contract WASM. Admin only.
    ///
    /// # Reentrancy review (issue #562)
    ///
    /// `update_current_contract_wasm` is a host call that does not invoke any
    /// user-controlled contract, so no callback can re-enter governance. The
    /// admin authorization check runs before the host call (checks before
    /// interactions) and no governance storage is mutated afterwards.
    pub fn upgrade(
        env: Env,
        admin: Address,
        new_wasm_hash: BytesN<32>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        env.deployer().update_current_contract_wasm(new_wasm_hash.clone());
        GovernanceEvents::contract_upgraded(&env, &new_wasm_hash);
        GovernanceEvents::upgraded(&env, &new_wasm_hash);
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Admin operations
    // -----------------------------------------------------------------------

    /// Update the quorum on an active proposal. Admin only.
    pub fn update_quorum(
        env: Env,
        admin: Address,
        proposal_id: u64,
        new_quorum: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        if new_quorum <= 0 {
            return Err(ContractError::InvalidQuorum);
        }

        // Reentrancy review (issue #562): `total_supply` is a read-only view
        // invoked before any governance state is written.
        let token = GovernanceStorage::voting_token(&env);
        let supply = TokenClient::new(&env, &token).total_supply();
        if new_quorum > supply {
            return Err(ContractError::QuorumExceedsSupply);
        }

        // Quorum floor check (issue #53)
        let min_quorum_bps = GovernanceStorage::min_quorum_bps(&env);
        if min_quorum_bps > 0 {
            let floor = supply
                .checked_mul(min_quorum_bps as i128)
                .and_then(|v| v.checked_div(10_000))
                .ok_or(ContractError::ArithmeticOverflow)?;
            if new_quorum < floor {
                return Err(ContractError::QuorumBelowFloor);
            }
        }

        let mut proposal = GovernanceStorage::proposal(&env, proposal_id)
            .ok_or(ContractError::ProposalNotFound)?;

        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        // Time-lock: only allowed within the first 10% of the voting period
        // AND at least QUORUM_TIMELOCK_SECS before the end.
        // This prevents both late-stage manipulation and last-minute changes.
        let now = env.ledger().timestamp();
        let duration = proposal.end_time.saturating_sub(proposal.start_time);
        let window = duration / 10;
        if now > proposal.start_time + window {
            return Err(ContractError::QuorumUpdateNotAllowed);
        }
        // Block updates within the final QUORUM_TIMELOCK_SECS of the voting period.
        if proposal.end_time.saturating_sub(now) < QUORUM_TIMELOCK_SECS {
            return Err(ContractError::QuorumUpdateNotAllowed);
        }

        let old_quorum = proposal.quorum;
        proposal.quorum = new_quorum;
        GovernanceStorage::set_proposal(&env, proposal_id, &proposal);
        GovernanceEvents::quorum_updated(&env, proposal_id, old_quorum, new_quorum);
        Ok(())
    }

    /// Initiate a two-step admin transfer. Current admin only.
    /// The new admin must call `accept_admin` to complete the transfer.
    /// This pattern prevents accidental admin loss and supports multisig accounts.
    pub fn propose_admin(
        env: Env,
        admin: Address,
        new_admin: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        // Guard: reject the all-zeros Stellar account (zero-address equivalent).
        // GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF is the strkey
        // encoding of a 32-byte zeroed public key — no valid keypair can sign for it.
        let zero_addr = Address::from_string(
            &soroban_sdk::String::from_str(
                &env,
                "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            ),
        );
        if new_admin == zero_addr {
            return Err(ContractError::InvalidNewAdmin);
        }

        GovernanceStorage::set_pending_admin(&env, Some(&new_admin));
        GovernanceEvents::admin_transfer_proposed(&env, &admin, &new_admin, env.ledger().timestamp());
        Ok(())
    }

    /// Update the voting token address. Admin only.
    /// Only allowed when no proposals are currently Active.
    pub fn update_voting_token(
        env: Env,
        admin: Address,
        new_token: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        let active_count = GovernanceStorage::active_proposal_count(&env);
        if active_count > 0 {
            return Err(ContractError::ProposalsStillActive);
        }

        let old_token = GovernanceStorage::voting_token(&env);
        GovernanceStorage::set_voting_token(&env, &new_token);
        GovernanceEvents::voting_token_updated(&env, &old_token, &new_token, &admin);
        Ok(())
    }

    /// Accept admin privileges. Called by the pending admin to complete the transfer.
    pub fn accept_admin(env: Env, pending_admin: Address) -> Result<(), ContractError> {
        pending_admin.require_auth();

        let current_pending = GovernanceStorage::pending_admin(&env)
            .ok_or(ContractError::NoPendingAdmin)?;

        if pending_admin != current_pending {
            return Err(ContractError::NotPendingAdmin);
        }

        let previous_admin = GovernanceStorage::admin(&env);
        GovernanceStorage::set_admin(&env, &pending_admin);
        GovernanceStorage::set_pending_admin(&env, None);
        GovernanceEvents::admin_transfer_accepted(&env, &previous_admin, &pending_admin, env.ledger().timestamp());
        Ok(())
    }

    /// Cancel a pending admin transfer. Admin only.
    /// Clears the pending admin without transferring privileges.
    pub fn cancel_admin_transfer(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        let pending = GovernanceStorage::pending_admin(&env)
            .ok_or(ContractError::NoPendingAdmin)?;

        GovernanceStorage::set_pending_admin(&env, None);
        GovernanceEvents::admin_transfer_cancelled(&env, &admin, &pending);
        Ok(())
    }

    /// Pause all state-changing operations. Admin only.
    pub fn pause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        if GovernanceStorage::paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        GovernanceStorage::set_paused(&env, true);
        GovernanceEvents::paused(&env, &admin);
        Ok(())
    }

    /// Returns `true` if the contract is currently paused.
    pub fn is_paused(env: Env) -> bool {
        GovernanceStorage::paused(&env)
    }

    /// Lightweight liveness check. Read-only; requires no auth.
    ///
    /// Returns `true` if the contract is initialized and not paused, and
    /// `false` if it is initialized but paused.
    ///
    /// # Errors
    /// Fails with [`ContractError::NotInitialized`] if the contract has not been
    /// initialized, so callers can tell that apart from a paused contract.
    pub fn ping(env: Env) -> bool {
        if GovernanceStorage::contract_state(&env) != ContractState::Ready {
            panic_with_error!(&env, ContractError::NotInitialized);
        }
        !GovernanceStorage::paused(&env)
    }

    /// Returns the vote-concentration circuit breaker threshold in basis points.
    /// A value of 0 means the circuit breaker is disabled.
    pub fn get_concentration_threshold_bps(env: Env) -> u32 {
        GovernanceStorage::concentration_threshold_bps(&env)
    }

    /// Unpause the contract. Admin only.
    pub fn unpause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;

        if !GovernanceStorage::paused(&env) {
            return Err(ContractError::NotPaused);
        }
        GovernanceStorage::set_paused(&env, false);
        GovernanceEvents::unpaused(&env, &admin);
        Ok(())
    }

    /// Update the minimum token balance required to create proposals. Admin only.
    pub fn set_min_proposal_balance(
        env: Env,
        admin: Address,
        new_value: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;
        if new_value < 0 {
            return Err(ContractError::InsufficientBalance);
        }
        let old_value = GovernanceStorage::min_proposal_balance(&env);
        GovernanceStorage::set_min_proposal_balance(&env, new_value);
        GovernanceEvents::min_balance_updated(&env, &admin, old_value, new_value);
        Ok(())
    }

    /// Update the minimum token balance required to create proposals. Admin only.
    ///
    /// Alias of [`set_min_proposal_balance`](Self::set_min_proposal_balance)
    /// exposed under the name specified by issue #459. Emits
    /// `MinProposalBalanceUpdated`.
    pub fn update_min_proposal_balance(
        env: Env,
        admin: Address,
        new_balance: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;
        if new_balance < 0 {
            return Err(ContractError::InsufficientBalance);
        }
        let old_balance = GovernanceStorage::min_proposal_balance(&env);
        GovernanceStorage::set_min_proposal_balance(&env, new_balance);
        GovernanceEvents::min_proposal_balance_updated(&env, &admin, old_balance, new_balance);
        Ok(())
    }

    /// Update the per-proposer cooldown in seconds. Admin only.
    pub fn set_proposal_cooldown(
        env: Env,
        admin: Address,
        new_value: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;
        let old_value = GovernanceStorage::proposal_cooldown(&env);
        GovernanceStorage::set_proposal_cooldown(&env, new_value);
        GovernanceEvents::cooldown_updated(&env, &admin, old_value, new_value);
        Ok(())
    }

    /// Update the per-proposer cooldown in seconds. Admin only.
    ///
    /// Alias of `set_proposal_cooldown` (issue #460) that emits the
    /// `ProposalCooldownUpdated` event.
    pub fn update_proposal_cooldown(
        env: Env,
        admin: Address,
        new_cooldown: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;
        let old_value = GovernanceStorage::proposal_cooldown(&env);
        GovernanceStorage::set_proposal_cooldown(&env, new_cooldown);
        GovernanceEvents::proposal_cooldown_updated(&env, &admin, old_value, new_cooldown);
        Ok(())
    }

    /// Update the admin vote restriction flag. Admin only.
    ///
    /// Requires authorization from the current admin, persists the new value,
    /// and emits a `RestrictAdminVoteUpdated` event carrying the old and new
    /// values. Allows governance policy to change (e.g. after an admin transfer
    /// to a multisig) without redeploying the contract.
    pub fn set_restrict_admin_vote(
        env: Env,
        admin: Address,
        new_value: bool,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::assert_admin(&env, &admin)?;
        let old_value = GovernanceStorage::restrict_admin_vote(&env);
        GovernanceStorage::set_restrict_admin_vote(&env, new_value);
        GovernanceEvents::restrict_admin_vote_updated(&env, &admin, old_value, new_value);
        Ok(())
    }

    /// Return the current admin address.
    pub fn admin(env: Env) -> Address {
        GovernanceStorage::admin(&env)
    }

    /// Return the pending admin address, if any.
    pub fn pending_admin(env: Env) -> Option<Address> {
        GovernanceStorage::pending_admin(&env)
    }

    /// Return the pending admin address, if any.
    ///
    /// Query function for the two-step admin transfer: returns the address
    /// stored as `pending_admin` in instance storage, or `None` when no
    /// transfer is in progress. Requires no authorization, so the pending
    /// admin can verify they are expected to call `accept_admin`.
    pub fn get_pending_admin(env: Env) -> Option<Address> {
        GovernanceStorage::pending_admin(&env)
    }

    /// Return the contract version.
    pub fn version(env: Env) -> (u32, u32, u32) {
        GovernanceStorage::version(&env)
    }

    // -----------------------------------------------------------------------
    // Internal helpers
    // -----------------------------------------------------------------------

    fn assert_ready(env: &Env) -> Result<(), ContractError> {
        if GovernanceStorage::contract_state(env) != ContractState::Ready {
            return Err(ContractError::NotInitialized);
        }
        if GovernanceStorage::paused(env) {
            return Err(ContractError::ContractPaused);
        }
        Ok(())
    }

    fn assert_admin(env: &Env, caller: &Address) -> Result<(), ContractError> {
        if GovernanceStorage::admin(env) != *caller {
            return Err(ContractError::NotAdmin);
        }
        Ok(())
    }

    /// Reject the all-zeros Stellar account (zero-address equivalent).
    /// GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF is the strkey
    /// encoding of a 32-byte zeroed public key — no valid keypair can sign for it.
    fn assert_valid_recipient(env: &Env, recipient: &Address) -> Result<(), ContractError> {
        let zero_addr = Address::from_string(
            &soroban_sdk::String::from_str(
                env,
                "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            ),
        );
        if *recipient == zero_addr {
            return Err(ContractError::InvalidRecipient);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Unit tests for update_min_proposal_balance (issue #459)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod update_min_proposal_balance_tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup(env: &Env) -> (Address, Address) {
        let admin = Address::generate(env);
        let token = Address::generate(env);
        GovernanceContract::initialize(
            env.clone(),
            admin.clone(),
            token,
            100,
            0,
            0,
            false,
            None,
            0,
            0,
        )
        .unwrap();
        (admin, Address::generate(env))
    }

    #[test]
    fn update_min_proposal_balance_happy_path() {
        let env = Env::default();
        env.mock_all_auths();
        let (admin, _) = setup(&env);

        assert_eq!(GovernanceStorage::min_proposal_balance(&env), 100);

        GovernanceContract::update_min_proposal_balance(env.clone(), admin.clone(), 500).unwrap();
        assert_eq!(GovernanceStorage::min_proposal_balance(&env), 500);

        // Lowering the threshold is also allowed.
        GovernanceContract::update_min_proposal_balance(env.clone(), admin, 0).unwrap();
        assert_eq!(GovernanceStorage::min_proposal_balance(&env), 0);
    }

    #[test]
    fn update_min_proposal_balance_rejects_non_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let (_, non_admin) = setup(&env);

        let result = GovernanceContract::update_min_proposal_balance(env.clone(), non_admin, 500);
        assert_eq!(result, Err(ContractError::NotAdmin));
        // Value must be unchanged.
        assert_eq!(GovernanceStorage::min_proposal_balance(&env), 100);
    }

    #[test]
    fn update_min_proposal_balance_rejects_negative() {
        let env = Env::default();
        env.mock_all_auths();
        let (admin, _) = setup(&env);

        let result = GovernanceContract::update_min_proposal_balance(env.clone(), admin, -1);
        assert_eq!(result, Err(ContractError::InsufficientBalance));
        assert_eq!(GovernanceStorage::min_proposal_balance(&env), 100);
    }
}

// .

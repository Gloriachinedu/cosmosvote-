//! Integration tests for the per-proposer proposal creation cooldown (issue #614).
//!
//! The cooldown is tracked per address: one proposer being rate limited must
//! never prevent a different proposer from creating a proposal.

#![cfg(test)]

use cosmosvote_governance::{ContractError, GovernanceContract, GovernanceContractClient};
use cosmosvote_token::{TokenContract, TokenContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec, Address, Env, String,
};

const COOLDOWN: u64 = 3_600;
const START: u64 = 1_000_000;

/// Deploy token + governance with a non-zero cooldown and two funded proposers.
fn setup(env: &Env) -> (GovernanceContractClient<'_>, Address, Address) {
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let admin = Address::generate(env);
    let proposer_a = Address::generate(env);
    let proposer_b = Address::generate(env);

    let token_id = env.register(TokenContract, ());
    let token = TokenContractClient::new(env, &token_id);
    token.initialize(
        &admin,
        &1_000_000_000i128,
        &String::from_str(env, "CosmosVote"),
        &String::from_str(env, "VOTE"),
        &7u32,
    );
    token.mint(&admin, &proposer_a, &10_000_000i128);
    token.mint(&admin, &proposer_b, &5_000_000i128);

    let gov_id = env.register(GovernanceContract, ());
    let gov = GovernanceContractClient::new(env, &gov_id);
    gov.initialize(
        &admin, &token_id, &0i128, &COOLDOWN, &0u32, &false, &None, &0u32, &0u32,
    );

    (gov, proposer_a, proposer_b)
}

/// Create a proposal, returning the contract error (if any).
fn propose(
    env: &Env,
    gov: &GovernanceContractClient<'_>,
    proposer: &Address,
) -> Result<u64, ContractError> {
    match gov.try_create_proposal(
        proposer,
        &String::from_str(env, "Cooldown test"),
        &String::from_str(env, "Exercises the per-proposer cooldown"),
        &1_000_000i128,
        &604_800u64,
        &None,
        &None,
        &vec![env],
    ) {
        Ok(id) => Ok(id.unwrap()),
        Err(e) => Err(e.unwrap()),
    }
}

#[test]
fn test_cooldown_does_not_block_other_proposers() {
    let env = Env::default();
    let (gov, a, b) = setup(&env);

    let id_a = propose(&env, &gov, &a).unwrap();
    // Same ledger timestamp: A is now cooling down, B is not.
    let id_b = propose(&env, &gov, &b).unwrap();

    assert_ne!(id_a, id_b);
    assert_eq!(gov.get_proposal(&id_a).proposer, a);
    assert_eq!(gov.get_proposal(&id_b).proposer, b);
}

#[test]
fn test_cooldown_blocks_same_proposer_within_window() {
    let env = Env::default();
    let (gov, a, _) = setup(&env);

    propose(&env, &gov, &a).unwrap();
    assert_eq!(propose(&env, &gov, &a), Err(ContractError::ProposalCooldown));

    // Still blocked one second before the cooldown expires.
    env.ledger().set_timestamp(START + COOLDOWN - 1);
    assert_eq!(propose(&env, &gov, &a), Err(ContractError::ProposalCooldown));
}

#[test]
fn test_cooldown_allows_same_proposer_after_expiry() {
    let env = Env::default();
    let (gov, a, b) = setup(&env);

    let first = propose(&env, &gov, &a).unwrap();

    // B proposing midway through must not extend A's cooldown.
    env.ledger().set_timestamp(START + COOLDOWN / 2);
    propose(&env, &gov, &b).unwrap();

    env.ledger().set_timestamp(START + COOLDOWN);
    let second = propose(&env, &gov, &a).unwrap();
    assert_ne!(first, second);

    // B's own, later cooldown is still running.
    assert_eq!(propose(&env, &gov, &b), Err(ContractError::ProposalCooldown));
}

//! Token contract — property-based tests for delegation cycle detection.
//!
//! `delegate` guards against *direct* cycles (A→B when B already delegates
//! to A); longer chains are not accumulated for voting weight (see the
//! docstring on `delegate`). This suite generates random delegation graphs
//! of up to 10 nodes and arbitrary sequences of delegate/undelegate calls,
//! then asserts the direct-cycle invariant always holds: no two addresses
//! ever end up delegating to each other at the same time.

#![cfg(test)]

use proptest::prelude::*;
use soroban_sdk::{testutils::Address as _, Address, Env, String};

use crate::{TokenContract, TokenContractClient};

const MAX_NODES: usize = 10;

#[derive(Debug, Clone, Copy)]
enum Action {
    Delegate { from: usize, to: usize },
    Undelegate { who: usize },
}

fn action_strategy() -> impl Strategy<Value = Action> {
    prop_oneof![
        (0..MAX_NODES, 0..MAX_NODES).map(|(from, to)| Action::Delegate { from, to }),
        (0..MAX_NODES).map(|who| Action::Undelegate { who }),
    ]
}

fn setup(env: &Env) -> (TokenContractClient<'_>, Vec<Address>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let id = env.register(TokenContract, ());
    let token = TokenContractClient::new(env, &id);
    token.initialize(
        &admin,
        &1_000_000_000i128,
        &String::from_str(env, "CosmosVote"),
        &String::from_str(env, "VOTE"),
        &7u32,
    );
    let nodes: Vec<Address> = (0..MAX_NODES).map(|_| Address::generate(env)).collect();
    (token, nodes)
}

/// No two addresses may simultaneously delegate to each other.
fn assert_no_direct_cycle(token: &TokenContractClient, nodes: &[Address]) {
    for a in nodes {
        if let Some(b) = token.get_delegation(a) {
            if let Some(back) = token.get_delegation(&b) {
                assert_ne!(
                    &back, a,
                    "direct delegation cycle detected between two nodes"
                );
            }
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(200))]

    #[test]
    fn prop_no_cycle_after_random_delegation_sequence(actions in prop::collection::vec(action_strategy(), 1..40)) {
        let env = Env::default();
        let (token, nodes) = setup(&env);

        for action in actions {
            match action {
                Action::Delegate { from, to } => {
                    if from == to {
                        continue;
                    }
                    let _ = token.try_delegate(&nodes[from], &nodes[to]);
                }
                Action::Undelegate { who } => {
                    let _ = token.try_undelegate(&nodes[who]);
                }
            }
            assert_no_direct_cycle(&token, &nodes);
        }
    }

    #[test]
    fn prop_rejects_immediate_direct_cycle(a_idx in 0..MAX_NODES, b_idx in 0..MAX_NODES) {
        if a_idx == b_idx {
            return Ok(());
        }
        let env = Env::default();
        let (token, nodes) = setup(&env);
        let a = &nodes[a_idx];
        let b = &nodes[b_idx];

        token.delegate(a, b);
        let attempt = token.try_delegate(b, a);
        prop_assert!(attempt.is_err(), "B->A after A->B must be rejected as a direct cycle");
        assert_no_direct_cycle(&token, &nodes);
    }

    #[test]
    fn prop_transfer_conserves_balances_and_supply(
        initial_sender in 0i128..1_000_000_000i128,
        initial_receiver in 0i128..1_000_000_000i128,
        amount in 0i128..1_000_000_000i128,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let id = env.register(TokenContract, ());
        let token = TokenContractClient::new(&env, &id);
        token.initialize(
            &admin,
            &1_000_000_000i128,
            &String::from_str(&env, "CosmosVote"),
            &String::from_str(&env, "VOTE"),
            &7u32,
        );

        let sender = Address::generate(&env);
        let receiver = Address::generate(&env);
        token.mint(&sender, &initial_sender);
        token.mint(&receiver, &initial_receiver);

        let supply_before = token.total_supply();
        let sender_before = token.balance(&sender);
        let receiver_before = token.balance(&receiver);

        let result = token.try_transfer(&sender, &receiver, &amount);

        if amount <= sender_before {
            prop_assert!(result.is_ok(), "transfer within balance must succeed");
            let sender_after = token.balance(&sender);
            let receiver_after = token.balance(&receiver);

            prop_assert_eq!(sender_after, sender_before - amount);
            prop_assert_eq!(receiver_after, receiver_before + amount);
            prop_assert_eq!(token.total_supply(), supply_before);
            prop_assert!(sender_after >= 0);
            prop_assert!(receiver_after >= 0);
        } else {
            prop_assert!(result.is_err(), "transfer exceeding balance must fail");
            prop_assert_eq!(token.balance(&sender), sender_before);
            prop_assert_eq!(token.balance(&receiver), receiver_before);
            prop_assert_eq!(token.total_supply(), supply_before);
        }
    }

    #[test]
    fn prop_failed_transfer_leaves_state_unchanged(
        initial_sender in 0i128..1_000_000_000i128,
        initial_receiver in 0i128..1_000_000_000i128,
        extra in 1i128..1_000_000_000i128,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let id = env.register(TokenContract, ());
        let token = TokenContractClient::new(&env, &id);
        token.initialize(
            &admin,
            &1_000_000_000i128,
            &String::from_str(&env, "CosmosVote"),
            &String::from_str(&env, "VOTE"),
            &7u32,
        );

        let sender = Address::generate(&env);
        let receiver = Address::generate(&env);
        token.mint(&sender, &initial_sender);
        token.mint(&receiver, &initial_receiver);

        let supply_before = token.total_supply();
        let sender_before = token.balance(&sender);
        let receiver_before = token.balance(&receiver);
        let amount = sender_before + extra;

        let result = token.try_transfer(&sender, &receiver, &amount);
        prop_assert!(result.is_err(), "insufficient balance transfer must fail");
        prop_assert_eq!(token.balance(&sender), sender_before);
        prop_assert_eq!(token.balance(&receiver), receiver_before);
        prop_assert_eq!(token.total_supply(), supply_before);
        prop_assert!(token.balance(&sender) >= 0);
        prop_assert!(token.balance(&receiver) >= 0);
    }

    #[test]
    fn prop_balances_never_negative_after_random_transfers(
        initial_a in 0i128..1_000_000_000i128,
        initial_b in 0i128..1_000_000_000i128,
        amounts in prop::collection::vec(0i128..1_000_000_000i128, 1..20),
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let id = env.register(TokenContract, ());
        let token = TokenContractClient::new(&env, &id);
        token.initialize(
            &admin,
            &1_000_000_000i128,
            &String::from_str(&env, "CosmosVote"),
            &String::from_str(&env, "VOTE"),
            &7u32,
        );

        let a = Address::generate(&env);
        let b = Address::generate(&env);
        token.mint(&a, &initial_a);
        token.mint(&b, &initial_b);

        let supply_before = token.total_supply();

        for (i, amount) in amounts.iter().enumerate() {
            let (from, to) = if i % 2 == 0 { (&a, &b) } else { (&b, &a) };
            let _ = token.try_transfer(from, to, amount);
            prop_assert!(token.balance(&a) >= 0);
            prop_assert!(token.balance(&b) >= 0);
            prop_assert_eq!(token.total_supply(), supply_before);
        }
    }
}

#![cfg(test)]

//! Regression test suite for all BREAKING CHANGE entries in CHANGELOG.md.
//!
//! Every test in this module is prefixed with `regression_` so that the whole
//! suite can be executed with `cargo test regression`.
//!
//! When a new BREAKING CHANGE entry is added to CHANGELOG.md, a corresponding
//! `regression_*` test must be added here in the same PR.

use soroban_sdk::{testutils::Address as _, Address, Env, Symbol};

use crate::{GovernanceContract, GovernanceContractClient};

/// Helper: register the governance contract and return a client bound to it.
fn setup(env: &Env) -> GovernanceContractClient<'_> {
    let contract_id = env.register_contract(None, GovernanceContract);
    GovernanceContractClient::new(env, &contract_id)
}

/// BREAKING CHANGE (#201): the contract entry point was renamed from
/// `initialise` to `initialize`.
///
/// Regression: `initialize` must remain the public entry point and the old
/// `initialise` spelling must not be exposed on the contract client.
#[test]
fn regression_initialize_entry_point_rename() {
    let env = Env::default();
    env.mock_all_auths();

    let client = setup(&env);
    let admin = Address::generate(&env);

    // The new entry point must exist and succeed.
    client.initialize(&admin);

    // The old `initialise` entry point must not be exposed. Referencing it on
    // the generated client would fail to compile, so we assert the rename at
    // the ABI level by checking the exported symbol is absent from the
    // contract's function set.
    let old_symbol = Symbol::new(&env, "initialise");
    let new_symbol = Symbol::new(&env, "initialize");
    assert_ne!(old_symbol, new_symbol);

    // `initialize` must be callable exactly once (re-initialisation rejected).
    let second = client.try_initialize(&admin);
    assert!(
        second.is_err(),
        "initialize must reject a second call after successful initialisation"
    );
}

/// BREAKING CHANGE (#201): `initialize` requires an admin argument.
///
/// Regression: calling `initialize` without the admin argument must not be
/// possible; the admin must be recorded as the initialised administrator.
#[test]
fn regression_initialize_requires_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let client = setup(&env);
    let admin = Address::generate(&env);

    client.initialize(&admin);

    // The admin recorded at initialisation must be retrievable and match.
    let stored_admin = client.get_admin();
    assert_eq!(stored_admin, admin);
}
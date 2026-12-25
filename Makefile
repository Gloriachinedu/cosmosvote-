.PHONY: all build test fmt fmt-check lint clean doc check load-test

# Default target
all: build

## Build WASM binaries for all contracts
build:
	cargo build --release --target wasm32-unknown-unknown

## Run all unit and property-based tests (includes token prop_tests.rs invariants)
test:
	cargo test --all --features testutils

## Run tests with output
test-verbose:
	cargo test --all --features testutils -- --nocapture

## Run tests for governance contract only
test-governance:
	cargo test -p cosmosvote-governance --features testutils

## Run tests for token contract only
test-token:
	cargo test -p cosmosvote-token --features testutils

## Run property-based tests only
test-prop:
	cargo test prop_ --all --features testutils

## Run integration tests only
test-integration:
	cargo test -p cosmosvote-governance --test delegation_vote_weight_tests --features testutils
	cargo test -p cosmosvote-governance --test notification_integration_tests
	cargo test -p cosmosvote-governance --test proposal_cooldown_integration_tests --features testutils
	cargo test -p cosmosvote-governance --test integration_tests --features testutils

## Format code
fmt:
	cargo fmt --all

## Check formatting without modifying files
fmt-check:
	cargo fmt --all -- --check

## Run Clippy linter
lint:
	cargo clippy --all-targets --all-features -- -D warnings

## Run instruction-count benchmarks against the committed baseline (fails on >10% regression)
bench:
	cargo test -p cosmosvote-governance bench_ --features testutils -- --nocapture

## Intentionally update tests/baselines/perf_contract_execution.json to the current instruction counts.
## Review the resulting diff carefully before committing it.
bench-update:
	BENCH_UPDATE=1 cargo test -p cosmosvote-governance bench_ --features testutils -- --nocapture --test-threads=1

## Check compilation without building
cargo-check:
	cargo check --all-targets

## Generate documentation
doc:
	cargo doc --no-deps --open

## Remove build artifacts
clean:
	cargo clean

## Run coverage and generate HTML + XML reports (requires cargo-tarpaulin)
coverage:
	cargo tarpaulin --out Html Xml --output-dir coverage/ --features testutils --exclude-files "*/test*"

## Run coverage and fail if below 60% threshold
coverage-check:
	cargo tarpaulin --out Xml --output-dir coverage/ --features testutils --exclude-files "*/test*" --fail-under 60

## Build with debug logs enabled
build-debug:
	cargo build --release --target wasm32-unknown-unknown --features testutils

## Show WASM binary sizes
wasm-size: build
	@echo "=== WASM binary sizes ==="
	@find target/wasm32-unknown-unknown/release -name "*.wasm" | xargs ls -lh 2>/dev/null || echo "No WASM files found"

## Run mutation tests against governance contract (requires cargo-mutants)
mutants:
	cargo mutants -p cosmosvote-governance --features testutils

## Run k6 load tests against a testnet RPC endpoint (requires k6).
## Override the target with: make load-test LOAD_TEST_RPC_URL=https://rpc.example.com
LOAD_TEST_RPC_URL ?= https://rpc.testnet.cosmosvote.example
LOAD_TEST_SCRIPT ?= loadtest/k6/cosmosvote_load_test.js
LOAD_TEST_RESULTS_DIR ?= loadtest/results

load-test:
	@command -v k6 >/dev/null 2>&1 || { echo "k6 is required: https://k6.io/docs/get-started/installation/"; exit 1; }
	@mkdir -p $(LOAD_TEST_RESULTS_DIR)
	k6 run \
		-e RPC_URL=$(LOAD_TEST_RPC_URL) \
		--summary-export $(LOAD_TEST_RESULTS_DIR)/summary.json \
		--out json=$(LOAD_TEST_RESULTS_DIR)/results.json \
		$(LOAD_TEST_SCRIPT)

## Run all local pre-commit validations (lint, fmt check, tests, TypeScript, env example).
## This target is for local development; CI uses `make ci`.
check:
	$(MAKE) lint
	$(MAKE) fmt-check
	$(MAKE) test
	@if [ -f frontend/tsconfig.json ]; then \
		(cd frontend && npx tsc --noEmit); \
	else \
		echo "Skipping TypeScript check: frontend/tsconfig.json not found"; \
	fi
	@if [ -x scripts/check_env_example.sh ]; then \
		scripts/check_env_example.sh; \
	else \
		bash scripts/check_env_example.sh; \
	fi

## Run all checks (CI equivalent)
ci: fmt-check lint test build

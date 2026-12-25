# Frontend API Reference

Reference for the contract RPC helpers in `frontend/src/api.ts`. All functions are async and communicate with the Soroban RPC endpoint configured via environment variables.

---

## Setup

```ts
// frontend/src/config.ts resolves the active network from VITE_NETWORK
import { config } from './config';
// config.rpcUrl, config.governanceContractId, config.tokenContractId
```

All helpers use `simulateCall` internally — a read-only Soroban simulation that does not require a signed transaction or a real account.

---

## Internal: `simulateCall`

```ts
async function simulateCall(
  contractId: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<unknown>
```

Builds a Soroban transaction against a dummy account, submits it via `SorobanRpc.Server.simulateTransaction`, and returns the decoded native value.

- Uses a zero-sequence dummy account — valid for read-only simulation only.
- Throws if the simulation result is missing (e.g., method not found or contract error).

---

## Governance Contract Helpers

### `fetchProposalCount`

```ts
export async function fetchProposalCount(): Promise<number>
```

Returns the total number of proposals ever created.

**Returns:** `number` — monotonically increasing proposal count.

**Example:**

```ts
import { fetchProposalCount } from './api';

const count = await fetchProposalCount();
console.log(`Total proposals: ${count}`);
```

---

### `fetchProposal`

```ts
export async function fetchProposal(id: number): Promise<Proposal>
```

Fetches a single proposal by its numeric ID.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `id` | `number` | Proposal ID (0-indexed, must be < `fetchProposalCount()`) |

**Returns:** `Proposal`

```ts
interface Proposal {
  id: bigint;
  proposer: string;       // Stellar address
  title: string;
  description: string;
  votes_yes: bigint;
  votes_no: bigint;
  votes_abstain: bigint;
  quorum: bigint;         // Minimum total votes required to pass
  start_time: bigint;     // Unix timestamp (seconds)
  end_time: bigint;       // Unix timestamp (seconds)
  state: ProposalState;   // 'Active' | 'Passed' | 'Rejected' | 'Executed' | 'Cancelled'
}
```

**Example:**

```ts
import { fetchProposal } from './api';

const proposal = await fetchProposal(0);
console.log(proposal.title);       // "Fund community grants"
console.log(proposal.state);       // "Active"
console.log(proposal.votes_yes);   // 5000000n
```

**Throws** if the proposal ID does not exist (simulation returns no result).

---

### `fetchAllProposals`

```ts
export async function fetchAllProposals(): Promise<Proposal[]>
```

Fetches every proposal by calling `fetchProposalCount` then `fetchProposal` for each ID in parallel.

**Returns:** `Proposal[]` — ordered by proposal ID ascending (0, 1, 2, …).

**Example:**

```ts
import { fetchAllProposals } from './api';

const proposals = await fetchAllProposals();
const active = proposals.filter(p => p.state === 'Active');
```

> For large governance systems with many proposals, consider paginating manually with `fetchProposal` to avoid excessive parallel RPC calls.

---

### `fetchHasVoted`

```ts
export async function fetchHasVoted(proposalId: number, voter: string): Promise<boolean>
```

Checks whether a given address has already voted on a proposal.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `proposalId` | `number` | Proposal ID |
| `voter` | `string` | Stellar address of the voter |

**Returns:** `boolean`

**Example:**

```ts
import { fetchHasVoted } from './api';

const voted = await fetchHasVoted(0, 'GAAZI4TCR3TY5OJHCTJC2A4QSY6...');
if (voted) {
  console.log('Already voted on this proposal');
}
```

---

### `fetchVoteRecord`

```ts
export async function fetchVoteRecord(
  proposalId: number,
  voter: string
): Promise<VoteRecord | null>
```

Returns the vote record for a given voter on a proposal, or `null` if the voter has not voted.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `proposalId` | `number` | Proposal ID |
| `voter` | `string` | Stellar address of the voter |

**Returns:** `VoteRecord | null`

```ts
interface VoteRecord {
  vote: VoteType;   // 'Yes' | 'No' | 'Abstain'
  weight: bigint;   // Token balance at time of vote
}
```

**Example:**

```ts
import { fetchVoteRecord } from './api';

const record = await fetchVoteRecord(0, 'GAAZI4TCR3TY5OJHCTJC2A4QSY6...');
if (record) {
  console.log(record.vote);    // "Yes"
  console.log(record.weight);  // 1000000n
}
```

---

## Token Contract Helpers

### `fetchTokenBalance`

```ts
export async function fetchTokenBalance(address: string): Promise<bigint>
```

Returns the governance token balance for a given Stellar address.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `address` | `string` | Stellar address to query |

**Returns:** `bigint` — raw token units (divide by `10 ** decimals` for display).

**Example:**

```ts
import { fetchTokenBalance, fetchTokenDecimals } from './api';

const [balance, decimals] = await Promise.all([
  fetchTokenBalance('GAAZI4TCR3TY5OJHCTJC2A4QSY6...'),
  fetchTokenDecimals(),
]);
const display = Number(balance) / 10 ** decimals;
console.log(`Balance: ${display} VOTE`);
```

---

### `fetchTokenDecimals`

```ts
export async function fetchTokenDecimals(): Promise<number>
```

Returns the number of decimal places for the governance token (typically `7` for Stellar tokens).

**Returns:** `number`

**Example:**

```ts
import { fetchTokenDecimals } from './api';

const decimals = await fetchTokenDecimals(); // 7
```

---

## Error Handling

All helpers throw a plain `Error` if the simulation fails. Wrap calls in `try/catch`:

```ts
try {
  const proposal = await fetchProposal(99);
} catch (err) {
  console.error('Failed to fetch proposal:', err);
}
```

Common failure reasons:
- Invalid or non-existent proposal ID
- RPC endpoint unreachable
- Contract IDs not set in environment variables (caught by `validateConfig()` on startup)

---

## Types Reference

Full types are defined in `frontend/src/types.ts`:

```ts
export type ProposalState = 'Active' | 'Passed' | 'Rejected' | 'Executed' | 'Cancelled';
export type VoteType = 'Yes' | 'No' | 'Abstain';

export interface Proposal { ... }   // see fetchProposal above
export interface VoteRecord { ... } // see fetchVoteRecord above
export interface NetworkConfig {
  rpcUrl: string;
  networkPassphrase: string;
  governanceContractId: string;
  tokenContractId: string;
}
```

---

## Contract Testing

The helpers in `api.ts` assume specific response shapes from the Soroban contracts. To catch silent runtime failures when a backend field is renamed or its type changes, the frontend includes **contract tests** that validate every `api.ts` call site against a declared schema.

### Schema definitions

Schemas live in `frontend/src/contracts/schemas.ts` and describe the expected decoded shape of each contract method response. They are written with [Zod](https://zod.dev/) and mirror the TypeScript interfaces in `types.ts`:

```ts
// frontend/src/contracts/schemas.ts
export const ProposalSchema = z.object({
  id: z.bigint(),
  proposer: z.string(),
  title: z.string(),
  description: z.string(),
  votes_yes: z.bigint(),
  votes_no: z.bigint(),
  votes_abstain: z.bigint(),
  quorum: z.bigint(),
  start_time: z.bigint(),
  end_time: z.bigint(),
  state: z.enum(['Active', 'Passed', 'Rejected', 'Executed', 'Cancelled']),
});

export const VoteRecordSchema = z.object({
  vote: z.enum(['Yes', 'No', 'Abstain']),
  weight: z.bigint(),
});

export const ProposalCountSchema = z.bigint();
export const HasVotedSchema = z.boolean();
export const TokenBalanceSchema = z.bigint();
export const TokenDecimalsSchema = z.number().int().nonnegative();
```

Each schema is the single source of truth for the wire contract. If a backend field is renamed (e.g. `votes_yes` → `yes_votes`) or changes type (e.g. `bigint` → `number`), the schema must be updated deliberately — the tests will fail otherwise.

### Mock-based contract tests

Tests live in `frontend/src/__tests__/api.contract.test.ts` and use [MSW](https://mswjs.io/) to intercept the Soroban RPC `simulateTransaction` request. Each test:

1. Registers an MSW handler that returns a canned `simulateTransaction` response containing an XDR-encoded value for the method under test.
2. Calls the corresponding `api.ts` helper.
3. Asserts the returned value parses against the matching Zod schema (`Schema.parse(result)`), failing on any mismatch.

Example:

```ts
it('fetchProposal returns a valid Proposal', async () => {
  server.use(sorobanSimulateHandler('get_proposal', encodeProposal(fixtureProposal)));
  const proposal = await fetchProposal(0);
  expect(() => ProposalSchema.parse(proposal)).not.toThrow();
});
```

Because the tests exercise the real `api.ts` code path (XDR decoding → native value → schema validation), a schema mismatch fails CI before deployment.

### Covered call sites

| `api.ts` helper | Contract method | Schema |
|-----------------|-----------------|--------|
| `fetchProposalCount` | `get_proposal_count` | `ProposalCountSchema` |
| `fetchProposal` | `get_proposal` | `ProposalSchema` |
| `fetchAllProposals` | `get_proposal_count` + `get_proposal` | `ProposalCountSchema`, `ProposalSchema` |
| `fetchHasVoted` | `has_voted` | `HasVotedSchema` |
| `fetchVoteRecord` | `get_vote_record` | `VoteRecordSchema` (nullable) |
| `fetchTokenBalance` | `balance` | `TokenBalanceSchema` |
| `fetchTokenDecimals` | `decimals` | `TokenDecimalsSchema` |

### Running the tests

```bash
cd frontend
npm run test:contract
```

The `test:contract` script runs the contract test suite in isolation and is also invoked as part of the frontend CI pipeline (`npm test`). A schema mismatch fails the build and blocks deployment.

### Updating schemas when backend shapes change

When a contract method's response shape changes:

1. Update the corresponding interface in `frontend/src/types.ts`.
2. Update the matching Zod schema in `frontend/src/contracts/schemas.ts`.
3. Update the fixture/encoder used by the MSW handler in `frontend/src/__tests__/api.contract.test.ts`.
4. Update the relevant section of this document.
5. Run `npm run test:contract` locally and confirm the suite passes.

Do **not** loosen a schema (e.g. switching to `z.any()`) to make a failing test pass — fix the mismatch at the source so the contract stays enforced.

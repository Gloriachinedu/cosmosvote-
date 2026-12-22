import {
  SorobanRpc,
  TransactionBuilder,
  Account,
  Operation,
  xdr,
  scValToNative,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import { config } from './config';
import type { Proposal, VoteRecord, TreasuryInfo, ProposalComment } from './types';

const server = new SorobanRpc.Server(config.rpcUrl);

// ---------------------------------------------------------------------------
// Simulation error — distinct from real on-chain failures.
// ---------------------------------------------------------------------------

export class SimulationError extends Error {
  constructor(
    message: string,
    public readonly raw: SorobanRpc.Api.SimulateTransactionResponse,
  ) {
    super(message);
    this.name = 'SimulationError';
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function buildTx(
  senderOrDummy: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): ReturnType<TransactionBuilder['build']> {
  const account = new Account(senderOrDummy, '0');
  return new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: method,
        args,
      }),
    )
    .setTimeout(30)
    .build();
}

// Simulate a read-only contract call without a real account
async function simulateCall(
  contractId: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  // Use a zero-sequence dummy account — valid for simulation only
  const dummyAccount = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN';
  const tx = buildTx(dummyAccount, contractId, method, args);
  const result = (await server.simulateTransaction(
    tx
  )) as SorobanRpc.Api.SimulateTransactionSuccessResponse;

  if (!result.result) throw new Error(`Simulation failed for ${method}`);
  return scValToNative(result.result.retval);
}

export async function checkRpcReachability(): Promise<void> {
  try {
    const response = await fetch(config.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth', params: [] }),
    });

    if (!response.ok) {
      throw new Error(`RPC returned HTTP ${response.status}`);
    }

    const body = await response.json();
    if (body.error) {
      throw new Error(`RPC error: ${JSON.stringify(body.error)}`);
    }
  } catch (err) {
    throw new Error(
      `Unable to reach Soroban RPC at ${config.rpcUrl}. Confirm the RPC endpoint is running and that CORS allows browser access. ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

// ---------------------------------------------------------------------------
// Offline / service-worker cache support
// ---------------------------------------------------------------------------

/**
 * Canonical, cacheable URL for a proposal read request. The service worker
 * matches this exact path pattern so cached proposals can be served while
 * offline. Keep this in sync with the SW route in `public/sw.js`.
 */
export function proposalCacheUrl(id: number): string {
  return `/api/proposals/${id}`;
}

/** Dispatched when a proposal was served from the offline cache. */
export const PROPOSAL_CACHE_EVENT = 'proposal-cache-hit';

function notifyCacheHit(id: number): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PROPOSAL_CACHE_EVENT, { detail: { id } }));
}

/**
 * Reads a proposal from the service-worker cache (if available). Returns
 * `null` when the cache is unavailable or the entry is missing.
 */
async function readCachedProposal(id: number): Promise<Proposal | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open('proposals-v1');
    const response = await cache.match(proposalCacheUrl(id));
    if (!response) return null;
    return (await response.json()) as Proposal;
  } catch {
    return null;
  }
}

/**
 * Stores a proposal in the service-worker cache so it remains readable while
 * offline. Failures are non-fatal.
 */
async function writeCachedProposal(id: number, proposal: Proposal): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open('proposals-v1');
    await cache.put(
      proposalCacheUrl(id),
      new Response(JSON.stringify(proposal), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  } catch {
    // Cache quota or unsupported environment — ignore.
  }
}

export async function fetchProposalCount(): Promise<number> {
  const count = await simulateCall(config.governanceContractId, 'proposal_count');
  return Number(count);
}

export async function fetchProposal(id: number): Promise<Proposal> {
  try {
    const raw = await simulateCall(
      config.governanceContractId,
      'get_proposal',
      nativeToScVal(BigInt(id), { type: 'u64' })
    );
    const proposal = raw as Proposal;
    // Refresh the offline cache on every successful online read.
    void writeCachedProposal(id, proposal);
    return proposal;
  } catch (err) {
    // Network unavailable — fall back to a previously cached copy.
    const cached = await readCachedProposal(id);
    if (cached) {
      notifyCacheHit(id);
      return cached;
    }
    throw err;
  }
}

export async function fetchAllProposals(
  onProgress?: (loaded: number, total: number) => void
): Promise<Proposal[]> {
  let count: number;
  try {
    count = await fetchProposalCount();
  } catch (err) {
    // Offline: derive the proposal list from whatever is cached.
    if (typeof caches === 'undefined') throw err;
    const cache = await caches.open('proposals-v1');
    const keys = await cache.keys();
    const ids = keys
      .map(k => {
        const match = new URL(k.url).pathname.match(/^\/api\/proposals\/(\d+)$/);
        return match ? Number(match[1]) : null;
      })
      .filter((id): id is number => id !== null)
      .sort((a, b) => a - b);
    if (ids.length === 0) throw err;
    const cached = await Promise.all(ids.map(id => readCachedProposal(id)));
    return cached.filter((p): p is Proposal => p !== null);
  }

  const results = await Promise.allSettled(
    Array.from({ length: count }, (_, i) => fetchProposal(i))
  );
  const proposals = results
    .filter((r): r is PromiseFulfilledResult<Proposal> => {
      if (r.status === 'rejected') {
        console.error('[fetchAllProposals] failed to fetch proposal:', r.reason);
        return false;
      }
      return true;
    })
    .map(r => r.value);
  onProgress?.(proposals.length, count);
  return proposals;
}

export async function fetchHasVoted(proposalId: number, voter: string): Promise<boolean> {
  const result = await simulateCall(
    config.governanceContractId,
    'has_voted',
    nativeToScVal(BigInt(proposalId), { type: 'u64' }),
    nativeToScVal(voter, { type: 'address' })
  );
  return Boolean(result);
}

export async function fetchVoteRecord(
  proposalId: number,
  voter: string
): Promise<VoteRecord | null> {
  try {
    const result = await simulateCall(
      config.governanceContractId,
      'get_vote',
      nativeToScVal(BigInt(proposalId), { type: 'u64' }),
      nativeToScVal(voter, { type: 'address' })
    );
    return result as VoteRecord;
  } catch {
    return null;
  }
}

export async function fetchTokenBalance(address: string): Promise<bigint> {
  const result = await simulateCall(
    config.tokenContractId,
    'balance',
    nativeToScVal(address, { type: 'address' })
  );
  return BigInt(String(result));
}

export async function fetchTokenDecimals(): Promise<number> {
  const result = await simulateCall(
    config.tokenContractId,
    'decimals'
  );
  return Number(result);
}

export async function fetchDelegation(owner: string): Promise<string | null> {
  try {
    const result = await simulateCall(
      config.tokenContractId,
      'get_delegation',
      nativeToScVal(owner, { type: 'address' })
    );
    return result ? String(result) : null;
  } catch {
    return null;
  }
}

export async function fetchDelegatedWeight(voter: string, delegators: string[]): Promise<bigint> {
  const delegatorVals = delegators.map(d => nativeToScVal(d, { type: 'address' }));
  const result = await simulateCall(
    config.tokenContractId,
    'get_delegated_weight',
    nativeToScVal(voter, { type: 'address' }),
    xdr.ScVal.scvVec(delegatorVals)
  );
  return BigInt(String(result));
}

/**
 * Encodes a vote into the Soroban contract's Vote enum ScVal.
 *
 * The contract's Vote enum variants:
 *   0 = Yes, 1 = No, 2 = Abstain, 3 = Choice(u32 index)
 *
 * For standard votes pass a VoteType string ('Yes' | 'No' | 'Abstain').
 * For named-choice proposals pass { choice: number } with the 0-based index.
 *
 * Issue #14: Add support for Vote::Choice(u32) multi-choice proposals.
 */
export type VoteInput = 'Yes' | 'No' | 'Abstain' | { choice: number };

function encodeVoteArg(vote: VoteInput): xdr.ScVal {
  if (typeof vote === 'object' && 'choice' in vote) {
    // Vote::Choice(u32) — encode as a map/struct ScVal matching the Rust enum
    return xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('Choice'),
        val: nativeToScVal(BigInt(vote.choice), { type: 'u32' }),
      }),
    ]);
  }
  // Standard Yes / No / Abstain — encoded as simple u32 enum indices
  const idx = { Yes: 0, No: 1, Abstain: 2 }[vote];
  return nativeToScVal(idx, { type: 'u32' });
}

export async function castVote(
  walletAddress: string,
  proposalId: number,
  vote: VoteInput,
  signTx: (xdr: string, networkPassphrase: string) => Promise<string>,
): Promise<string> {
  // Fetch the current sequence number for the sender's account so the
  // transaction is valid on-chain.
  const accountData = await server.getAccount(walletAddress);
  const account = new Account(walletAddress, accountData.sequenceNumber());

  // Build the unsigned transaction.
  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: config.governanceContractId,
        function: 'cast_vote',
        args: [
          nativeToScVal(walletAddress, { type: 'address' }),
          nativeToScVal(BigInt(proposalId), { type: 'u64' }),
          encodeVoteArg(vote),
        ],
      })
    )
    .setTimeout(30)
    .build();

  // Simulate to get the resource fee and footprint, then assemble.
  const simResponse = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(simResponse)) {
    throw new SimulationError(`Simulation failed: ${simResponse.error}`, simResponse);
  }
  const assembledTx = SorobanRpc.assembleTransaction(tx, simResponse).build();

  // Sign with the user's real wallet (no dummy key).
  const signedXdr = await signTx(assembledTx.toXDR(), config.networkPassphrase);

  // Submit the signed transaction.
  const submitResponse = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, config.networkPassphrase)
  );

  if (submitResponse.status === 'ERROR') {
    throw new Error(`Transaction submission failed: ${submitResponse.errorResult}`);
  }

  return submitResponse.hash;
}

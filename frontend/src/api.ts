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
import { sanitizeWalletMessage } from './utils';
import type { Proposal, VoteRecord, TreasuryInfo, ProposalComment } from './types';

// ---------------------------------------------------------------------------
// Backend API helpers (off-chain data: comments, faucet history)
// ---------------------------------------------------------------------------

export interface PaginatedComments {
  comments: ProposalComment[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface FaucetClaimRecord {
  amount: string;
  timestamp: number;
  txHash: string;
}

function backendUrl(path: string): string {
  const base = config.backendUrl.replace(/\/+$/, '');
  return `${base}${path}`;
}

async function parseErrorResponse(response: Response, context: string): Promise<Error> {
  let detail = '';
  try {
    const body = await response.json();
    detail = body?.error ?? body?.message ?? JSON.stringify(body);
  } catch {
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
  }
  return new Error(
    `${context} failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
  );
}

export async function fetchProposalComments(
  proposalId: number,
  page = 1,
  limit = 20,
): Promise<PaginatedComments> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  const response = await fetch(
    backendUrl(`/proposals/${encodeURIComponent(String(proposalId))}/comments?${params.toString()}`),
  );
  if (!response.ok) {
    throw await parseErrorResponse(response, 'Fetching proposal comments');
  }
  const data = await response.json();
  const comments: ProposalComment[] = Array.isArray(data?.comments)
    ? data.comments
    : Array.isArray(data)
      ? data
      : [];
  const total = typeof data?.total === 'number' ? data.total : comments.length;
  const resolvedPage = typeof data?.page === 'number' ? data.page : page;
  const resolvedLimit = typeof data?.limit === 'number' ? data.limit : limit;
  const hasMore =
    typeof data?.hasMore === 'boolean'
      ? data.hasMore
      : resolvedPage * resolvedLimit < total;
  return { comments, total, page: resolvedPage, limit: resolvedLimit, hasMore };
}

export async function submitProposalComment(
  proposalId: number,
  walletAddress: string,
  content: string,
): Promise<ProposalComment> {
  const response = await fetch(
    backendUrl(`/proposals/${encodeURIComponent(String(proposalId))}/comments`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress, content }),
    },
  );
  if (!response.ok) {
    throw await parseErrorResponse(response, 'Submitting proposal comment');
  }
  const data = await response.json();
  return (data?.comment ?? data) as ProposalComment;
}

export async function fetchFaucetHistory(address: string): Promise<FaucetClaimRecord[]> {
  const response = await fetch(
    backendUrl(`/faucet/history/${encodeURIComponent(address)}`),
  );
  if (!response.ok) {
    throw await parseErrorResponse(response, 'Fetching faucet claim history');
  }
  const data = await response.json();
  if (Array.isArray(data)) return data as FaucetClaimRecord[];
  if (Array.isArray(data?.history)) return data.history as FaucetClaimRecord[];
  if (Array.isArray(data?.claims)) return data.claims as FaucetClaimRecord[];
  return [];
}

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
  const rawResponse = await server.simulateTransaction(tx);

  // Validate the response shape before touching any fields. A malformed RPC
  // response must never be dereferenced blindly or surfaced to the UI.
  if (
    rawResponse === null ||
    typeof rawResponse !== 'object' ||
    Array.isArray(rawResponse)
  ) {
    throw new SimulationError(
      'Simulation failed',
      rawResponse as SorobanRpc.Api.SimulateTransactionResponse,
    );
  }

  const response = rawResponse as SorobanRpc.Api.SimulateTransactionResponse;

  if (SorobanRpc.Api.isSimulationError(response)) {
    throw new SimulationError('Simulation failed', response);
  }

  const result = (response as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
  if (
    result === null ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !('retval' in result) ||
    result.retval === null ||
    result.retval === undefined ||
    !(result.retval instanceof xdr.ScVal)
  ) {
    throw new SimulationError('Simulation failed', response);
  }

  try {
    return scValToNative(result.retval);
  } catch {
    // Never leak decoding internals to the UI.
    throw new SimulationError('Simulation failed', response);
  }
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

/**
 * Issue #542: Fetch all proposals created by a given proposer address.
 * Reuses fetchAllProposals as the single source of truth so callers can share
 * cached data. Address matching is case-sensitive.
 */
export async function fetchProposalsByProposer(
  address: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<Proposal[]> {
  const all = await fetchAllProposals(onProgress);
  return all
    .filter(p => (p as unknown as { proposer?: string }).proposer === address)
    .sort((a, b) => {
      const aTime = Number((a as unknown as { start_time?: number | bigint }).start_time ?? 0);
      const bTime = Number((b as unknown as { start_time?: number | bigint }).start_time ?? 0);
      return bTime - aTime;
    });
}

/**
 * Issue #543: Determine when an address began holding governance tokens.
 * The contract does not expose a hold-start timestamp, so this falls back to
 * the earliest proposal start_time (or 0 when no proposals exist).
 */
export async function fetchTokenHoldStart(address: string): Promise<number> {
  try {
    const all = await fetchAllProposals();
    const times = all
      .map(p => Number((p as unknown as { start_time?: number | bigint }).start_time ?? 0))
      .filter(t => t > 0);
    if (times.length === 0) return 0;
    return Math.min(...times);
  } catch {
    return 0;
  }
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

export async function fetchTokenTotalSupply(): Promise<bigint> {
  const result = await simulateCall(
    config.tokenContractId,
    'total_supply'
  );
  return BigInt(String(result));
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
          nativeToScVal(sanitizeWalletMessage(walletAddress), { type: 'address' }),
          nativeToScVal(BigInt(proposalId), { type: 'u64' }),
          encodeVoteArg(vote),
        ],
      })
    )
    .setTimeout(30)
    .build();

  // Simulate to get the resource fee and footprint, then assemble.
  const simResponse = await server.simulateTransaction(tx);
  if (
    simResponse === null ||
    typeof simResponse !== 'object' ||
    Array.isArray(simResponse) ||
    SorobanRpc.Api.isSimulationError(simResponse)
  ) {
    // Keep raw details on the error instance for internal logging only.
    throw new SimulationError(
      'Simulation failed',
      simResponse as SorobanRpc.Api.SimulateTransactionResponse,
    );
  }
  const assembledTx = SorobanRpc.assembleTransaction(tx, simResponse).build();

  // Sign with the user's real wallet (no dummy key).
  const signedXdr = await signTx(assembledTx.toXDR(), config.networkPassphrase);

  // Submit the signed transaction.
  const submitResponse = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, config.networkPassphrase)
  );

  if (submitResponse.status === 'ERROR') {
    throw new Error('Transaction submission failed');
  }

  return submitResponse.hash;
}

/**
 * Cancels a proposal. The cancellation reason is user-generated text and is
 * sanitized before being encoded into the contract call.
 */
export async function cancelProposal(
  walletAddress: string,
  proposalId: number,
  reason: string,
  signTx: (xdr: string, networkPassphrase: string) => Promise<string>,
): Promise<string> {
  const accountData = await server.getAccount(walletAddress);
  const account = new Account(walletAddress, accountData.sequenceNumber());

  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: config.governanceContractId,
        function: 'cancel_proposal',
        args: [
          nativeToScVal(sanitizeWalletMessage(walletAddress), { type: 'address' }),
          nativeToScVal(BigInt(proposalId), { type: 'u64' }),
          nativeToScVal(sanitizeWalletMessage(reason), { type: 'string' }),
        ],
      })
    )
    .setTimeout(30)
    .build();

  const simResponse = await server.simulateTransaction(tx);
  if (
    simResponse === null ||
    typeof simResponse !== 'object' ||
    Array.isArray(simResponse) ||
    SorobanRpc.Api.isSimulationError(simResponse)
  ) {
    throw new SimulationError(
      'Simulation failed',
      simResponse as SorobanRpc.Api.SimulateTransactionResponse,
    );
  }
  const assembledTx = SorobanRpc.assembleTransaction(tx, simResponse).build();

  const signedXdr = await signTx(assembledTx.toXDR(), config.networkPassphrase);

  const submitResponse = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, config.networkPassphrase)
  );

  if (submitResponse.status === 'ERROR') {
    throw new Error('Transaction submission failed');
  }

  return submitResponse.hash;
}

/**
 * Creates a proposal. All user-generated string fields (title, description,
 * choice labels, discussion URL) are sanitized before encoding.
 */
export async function createProposal(
  walletAddress: string,
  title: string,
  description: string,
  choiceLabels: string[],
  discussionUrl: string,
  signTx: (xdr: string, networkPassphrase: string) => Promise<string>,
): Promise<string> {
  const accountData = await server.getAccount(walletAddress);
  const account = new Account(walletAddress, accountData.sequenceNumber());

  const sanitizedChoices = choiceLabels.map(label =>
    nativeToScVal(sanitizeWalletMessage(label), { type: 'string' }),
  );

  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: config.governanceContractId,
        function: 'create_proposal',
        args: [
          nativeToScVal(sanitizeWalletMessage(walletAddress), { type: 'address' }),
          nativeToScVal(sanitizeWalletMessage(title), { type: 'string' }),
          nativeToScVal(sanitizeWalletMessage(description), { type: 'string' }),
          xdr.ScVal.scvVec(sanitizedChoices),
          nativeToScVal(sanitizeWalletMessage(discussionUrl), { type: 'string' }),
        ],
      })
    )
    .setTimeout(30)
    .build();

  const simResponse = await server.simulateTransaction(tx);
  if (
    simResponse === null ||
    typeof simResponse !== 'object' ||
    Array.isArray(simResponse) ||
    SorobanRpc.Api.isSimulationError(simResponse)
  ) {
    throw new SimulationError(
      'Simulation failed',
      simResponse as SorobanRpc.Api.SimulateTransactionResponse,
    );
  }
  const assembledTx = SorobanRpc.assembleTransaction(tx, simResponse).build();

  const signedXdr = await signTx(assembledTx.toXDR(), config.networkPassphrase);

  const submitResponse = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, config.networkPassphrase)
  );

  if (submitResponse.status === 'ERROR') {
    throw new Error('Transaction submission failed');
  }

  return submitResponse.hash;
}

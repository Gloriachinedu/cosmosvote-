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

export async function fetchProposalCount(): Promise<number> {
  const count = await simulateCall(config.governanceContractId, 'proposal_count');
  return Number(count);
}

export async function fetchProposal(id: number): Promise<Proposal> {
  const raw = await simulateCall(
    config.governanceContractId,
    'get_proposal',
    nativeToScVal(BigInt(id), { type: 'u64' })
  );
  return raw as Proposal;
}

export async function fetchAllProposals(
  onProgress?: (loaded: number, total: number) => void
): Promise<Proposal[]> {
  const count = await fetchProposalCount();
  const results = await Promise.allSettled(
    Array.from({ length: count }, (_, i) => fetchProposal(i))
  );
  return results
    .filter((r): r is PromiseFulfilledResult<Proposal> => {
      if (r.status === 'rejected') {
        console.error('[fetchAllProposals] failed to fetch proposal:', r.reason);
        return false;
      }
      return true;
    })
    .map(r => r.value);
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

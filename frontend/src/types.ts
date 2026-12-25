// Governance contract types mirroring the Rust contract

export type ProposalState = 'Active' | 'Passed' | 'Rejected' | 'Executed' | 'Cancelled';
export type VoteType = 'Yes' | 'No' | 'Abstain';

export interface Proposal {
  id: bigint;
  proposer: string;
  title: string;
  description: string;
  cancellation_reason?: string | null;
  /** Off-chain discussion link (e.g. forum thread). Must be HTTPS when present. */
  discussion_url?: string | null;
  votes_yes: bigint;
  votes_no: bigint;
  votes_abstain: bigint;
  quorum: bigint;
  start_time: bigint;
  end_time: bigint;
  state: ProposalState;
  /**
   * Optional named choices for multi-choice proposals.
   * When non-empty, the frontend renders a choice list instead of the
   * standard Yes / No / Abstain buttons, and submits Vote::Choice(index)
   * to the contract.
   *
   * Issue #14: Add multi-choice proposal voting UI.
   */
  choices?: string[];
}

export interface VoteRecord {
  vote: VoteType;
  weight: bigint;
}

export interface NetworkConfig {
  rpcUrl: string;
  networkPassphrase: string;
  governanceContractId: string;
  tokenContractId: string;
  treasuryContractId: string;
}

// Treasury types
export type TreasuryProposalType = 'Transfer' | 'Allocation' | 'Spend' | 'Freeze';

export interface TreasuryInfo {
  contractId: string;
  balance: bigint;
  pendingTransfers: number;
  isActive: boolean;
}

export interface TreasuryProposal {
  proposal: Proposal;
  treasuryType: TreasuryProposalType;
  targetAddress: string;
  amount: bigint;
}

export interface VoteHistoryEntry {
  proposalId: bigint;
  proposalTitle: string;
  vote: VoteType;
  weight: bigint;
  timestamp: bigint;
}

// --- Comment / Annotation System (Issue #387) ---

export interface ProposalComment {
  id: string;
  proposalId: bigint;
  author: string;
  content: string;
  timestamp: number;
  txHash?: string;
}

/** Comments grouped by proposalId (stringified bigint key). */
export type CommentsStore = Record<string, ProposalComment[]>;

// --- Proposer Profile (Issue #542) ---

/** Route param for the proposer profile page: `/proposer/:address`. */
export type ProposerAddress = string;

// --- Governance Participation Badge (Issue #543) ---

export interface ParticipationScore {
  /** Number of proposals the user voted on while holding the governance token. */
  votedCount: number;
  /** Number of proposals the user was eligible to vote on (token held). */
  eligibleCount: number;
  /** votedCount / eligibleCount as a 0-100 percentage (0 when eligibleCount is 0). */
  percentage: number;
  /** Timestamp (ms) when the user's token holding period started, if known. */
  tokenHoldStart?: number;
}

// --- Governance Timeline View (Issue #547) ---

/** Layout mode for the proposal list. */
export type ViewMode = 'grid' | 'timeline';

/** A proposal projected onto a time axis for the timeline view. */
export interface TimelineProposal {
  proposal: Proposal;
  /** Start of the voting period (ms since epoch). */
  startMs: number;
  /** End of the voting period (ms since epoch). */
  endMs: number;
  /** Final/current state used for colour-coding the time-span bar. */
  state: ProposalState;
}

// --- Stellar Explorer helpers ---

/** Base URL for the Stellar explorer used by the active network. */
export const STELLAR_EXPLORER_BASE_URL = 'https://stellar.expert/explorer';

/**
 * Build a Stellar explorer URL for an account address.
 * Uses the active network segment (defaults to `public`).
 */
export function getExplorerAccountUrl(
  address: string,
  network: 'public' | 'testnet' | 'futurenet' = 'public',
): string {
  return `${STELLAR_EXPLORER_BASE_URL}/${network}/account/${address}`;
}
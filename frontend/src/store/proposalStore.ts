import { create } from 'zustand';
import type { Proposal, VoteRecord } from '../types';
import { fetchAllProposals, fetchTokenDecimals, fetchHasVoted, fetchVoteRecord } from '../api';

export interface OptimisticVote {
  vote: boolean;
  weight: number;
  /** Proposal tally snapshot before the optimistic update was applied */
  previousTally: { yes: number; no: number };
}

interface ProposalState {
  proposals: Proposal[];
  decimals: number;
  loading: boolean;
  error: string | null;
  progress: { loaded: number; total: number } | null;
  /** Map from proposal id (as string) to the connected user's vote record */
  votedMap: Map<string, VoteRecord>;
  /** Current page of the proposal list (1-based) */
  currentPage: number;
  /** Number of proposals displayed per page */
  pageSize: number;
  /** Layout mode for the proposal list */
  viewMode: 'grid' | 'timeline';
  /** Participation score (0-1) for the connected user, recomputed on proposal/vote changes */
  participationScore: number;

  // Actions
  /** Replace the proposal list (used by the frontend after an RPC fetch). */
  setProposals: (proposals: Proposal[], decimals?: number) => void;
  loadProposals: () => Promise<void>;
  loadVotesForUser: (walletAddress: string) => Promise<void>;
  clearVotes: () => void;
  setPage: (page: number) => void;
  setViewMode: (mode: 'grid' | 'timeline') => void;
  reconcileVotes: (proposals: Proposal[]) => void;
}

/** Returns proposals by the given proposer, most recent first (by start_time). */
export const getProposalsByProposer = (
  proposals: Proposal[],
  address: string
): Proposal[] => {
  const target = address.trim().toLowerCase();
  if (!target) return [];
  return proposals
    .filter((p) => String(p.proposer ?? '').trim().toLowerCase() === target)
    .slice()
    .sort((a, b) => {
      const aTime = Number(a.start_time) || 0;
      const bTime = Number(b.start_time) || 0;
      return bTime - aTime;
    });
};

/** Selector hook returning proposals for a proposer address, most recent first. */
export const useProposalsByProposer = (address: string): Proposal[] =>
  useProposalStore((state) => getProposalsByProposer(state.proposals, address));

/**
 * Computes the participation score: voted proposals / total proposals.
 * Returns a value between 0 and 1.
 */
export const computeParticipationScore = (
  proposals: Proposal[],
  votedMap: Map<string, VoteRecord>
): number => {
  if (proposals.length === 0) return 0;
  let voted = 0;
  for (const p of proposals) {
    if (votedMap.has(String(p.id))) voted += 1;
  }
  return voted / proposals.length;
};

/** Selector hook returning the participation score for the connected user. */
export const useParticipationScore = (): number =>
  useProposalStore((state) => state.participationScore);

export const DEFAULT_PAGE_SIZE = 10;

/** Returns the slice of proposals belonging to the given 1-based page. */
export const getPageProposals = (
  proposals: Proposal[],
  page: number,
  pageSize: number = DEFAULT_PAGE_SIZE
): Proposal[] => {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(proposals.length / safeSize));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const start = (safePage - 1) * safeSize;
  return proposals.slice(start, start + safeSize);
};

/** Selector hook returning the proposals for the current page. */
export const usePaginatedProposals = (): Proposal[] =>
  useProposalStore((state) => getPageProposals(state.proposals, state.currentPage, state.pageSize));

export const useProposalStore = create<ProposalState>((set, get) => ({
  proposals: [],
  decimals: 0,
  loading: false,
  error: null,
  progress: null,
  votedMap: new Map(),
  currentPage: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  viewMode: 'grid',
  participationScore: 0,

  setProposals: (proposals, decimals) => {
    set({
      proposals,
      decimals: decimals ?? get().decimals,
      currentPage: 1,
    });
  },

  loadProposals: async () => {
    set({ loading: true, error: null, progress: null });
    try {
      const [proposals, decimals] = await Promise.all([
        fetchAllProposals((loaded, total) => set({ progress: { loaded, total } })),
        fetchTokenDecimals(),
      ]);
      set({
        proposals,
        decimals,
        loading: false,
        progress: null,
        participationScore: computeParticipationScore(proposals, get().votedMap),
      });
      // Reconcile any pending optimistic votes against the fresh server data.
      get().reconcileVotes(proposals);
    } catch (err) {
      set({ error: String(err), loading: false, progress: null });
    }
  },

  loadVotesForUser: async (walletAddress) => {
    const { proposals } = get();
    const entries = await Promise.all(
      proposals.map(async (p) => {
        const voted = await fetchHasVoted(Number(p.id), walletAddress).catch(() => false);
        if (!voted) return null;
        const record = await fetchVoteRecord(Number(p.id), walletAddress).catch(() => null);
        return record ? [String(p.id), record] as [string, VoteRecord] : null;
      })
    );
    const votedMap = new Map<string, VoteRecord>(
      entries.filter((e): e is [string, VoteRecord] => e !== null)
    );
    set({
      votedMap,
      participationScore: computeParticipationScore(get().proposals, votedMap),
    });
  },

  clearVotes: () =>
    set({
      votedMap: new Map(),
      participationScore: computeParticipationScore(get().proposals, new Map()),
    }),

  setPage: (page) => {
    const { proposals, pageSize } = get();
    const totalPages = Math.max(1, Math.ceil(proposals.length / Math.max(1, pageSize)));
    const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
    set({ currentPage: safePage });
  },

  setViewMode: (mode) => set({ viewMode: mode }),

  reconcileVotes: (proposals) => {
    const { votedMap } = get();
    set({ participationScore: computeParticipationScore(proposals, votedMap) });
  },
}));

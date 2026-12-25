/**
 * MyVotes — voter history section for UserDashboard.
 *
 * Shows all proposals a connected wallet has voted on, with:
 *  - Proposal title and ID
 *  - Vote cast (Yes / No / Abstain) with icon
 *  - Vote weight used
 *  - Final proposal outcome (state)
 *  - Filter by outcome (All / Passed / Rejected / Active / Executed / Cancelled)
 *  - Empty state when no votes exist
 *  - Loading skeleton while data is fetching
 *
 * Issue #260
 */
import { useState } from 'react';
import type { Proposal, VoteRecord, ProposalState } from '../types';
import { formatTokenAmount } from '../utils';
import { exportVotesToCsv } from '../utils/csvExport';
import styles from './MyVotes.module.css';
import skeletonStyles from './ProposalSkeleton.module.css';

/** Maximum number of vote rows rendered per page before pagination activates. */
export const MY_VOTES_PAGE_SIZE = 50;

interface MyVotesProps {
  /** All proposals fetched from the chain. */
  proposals: Proposal[];
  /** Map of proposalId → VoteRecord for the connected wallet. */
  votedMap: Map<bigint, VoteRecord>;
  /** Token decimals for formatting weight. */
  decimals: number;
  /** True while vote history data is being fetched. */
  loading: boolean;
  /** Connected wallet address, used in the CSV export filename. */
  walletAddress?: string;
}

const VOTE_ICON: Record<string, string> = {
  Yes: '✅',
  No: '❌',
  Abstain: '⬜',
};

/** Descriptive alt text for the vote icons (informational images). */
const VOTE_ICON_ALT: Record<string, string> = {
  Yes: 'Voted Yes',
  No: 'Voted No',
  Abstain: 'Voted Abstain',
};

const STATE_BADGE_COLOR: Record<ProposalState, string> = {
  Active: '#2563eb',
  Passed: '#16a34a',
  Rejected: '#dc2626',
  Executed: '#7c3aed',
  Cancelled: '#6b7280',
};

type OutcomeFilter = 'All' | ProposalState;
const OUTCOME_FILTERS: OutcomeFilter[] = ['All', 'Active', 'Passed', 'Rejected', 'Executed', 'Cancelled'];

/** Skeleton row shown while loading. */
function MyVotesSkeleton() {
  return (
    <div
      className={styles.skeletonContainer}
      aria-busy="true"
      aria-label="Loading vote history…"
    >
      {[0, 1, 2].map(i => (
        <div key={i} className={styles.skeletonRow} aria-hidden="true">
          <div className={`${skeletonStyles.skeleton} ${styles.skeletonTitle}`} />
          <div className={`${skeletonStyles.skeleton} ${styles.skeletonVote}`} />
          <div className={`${skeletonStyles.skeleton} ${styles.skeletonWeight}`} />
          <div className={`${skeletonStyles.skeleton} ${styles.skeletonBadge}`} />
        </div>
      ))}
    </div>
  );
}

export function MyVotes({ proposals, votedMap, decimals, loading, walletAddress }: MyVotesProps) {
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('All');
  const [page, setPage] = useState(1);

  // Build the list of voted proposals with their VoteRecord attached
  const votedProposals = proposals
    .filter(p => votedMap.has(p.id))
    .map(p => ({ proposal: p, record: votedMap.get(p.id)! }));

  // Apply outcome filter
  const filtered =
    outcomeFilter === 'All'
      ? votedProposals
      : votedProposals.filter(({ proposal }) => proposal.state === outcomeFilter);

  const handleExportCsv = () => {
    if (filtered.length === 0) return;
    exportVotesToCsv(
      filtered.map(({ proposal, record }) => ({
        proposal_id: String(proposal.id),
        proposal_title: proposal.title,
        vote: record.vote,
        weight: formatTokenAmount(record.weight, decimals),
        timestamp: String(
          (record as VoteRecord & { timestamp?: number | bigint }).timestamp ??
            (proposal as Proposal & { timestamp?: number | bigint }).timestamp ??
            '',
        ),
      })),
      walletAddress,
    );
  };

  return (
    <section aria-labelledby="my-votes-heading" className={styles.container}>
      <div className={styles.header}>
        <h3 id="my-votes-heading" className={styles.heading}>
          🗳️ My Votes
        </h3>
        {!loading && votedProposals.length > 0 && (
          <button
            type="button"
            className={styles.exportBtn}
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            aria-label="Export vote history as CSV"
          >
            ⬇️ Export CSV
          </button>
        )}
        {/* Filter by outcome */}
        <div className={styles.filterRow} role="group" aria-label="Filter votes by outcome">
          {OUTCOME_FILTERS.map(f => (
            <button
              key={f}
              className={`${styles.filterBtn} ${outcomeFilter === f ? styles.filterBtnActive : ''}`}
              onClick={() => handleFilterChange(f)}
              aria-pressed={outcomeFilter === f}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Loading skeleton */}
      {loading && <MyVotesSkeleton />}

      {/* Empty state */}
      {!loading && votedProposals.length === 0 && (
        <div className={styles.emptyState} role="status">
          <img className={styles.emptyIcon} src="📭" alt="" aria-hidden="true" />
          <p>You haven't voted on any proposals yet.</p>
        </div>
      )}

      {/* No results for current filter */}
      {!loading && votedProposals.length > 0 && filtered.length === 0 && (
        <div className={styles.emptyState} role="status">
          <img className={styles.emptyIcon} src="🔍" alt="" aria-hidden="true" />
          <p>No votes match the <strong>{outcomeFilter}</strong> filter.</p>
        </div>
      )}

      {/* Vote rows */}
      {!loading && filtered.length > 0 && (
        <ul className={styles.list} aria-label="Voted proposals">
          {visibleRows.map(({ proposal: p, record }) => (
            <li key={String(p.id)} className={styles.row}>
              {/* Title + ID */}
              <div className={styles.titleCell}>
                <span className={styles.proposalId}>#{String(p.id)}</span>
                <span className={styles.proposalTitle}>{p.title}</span>
              </div>

              {/* Vote cast */}
              <div className={styles.voteCell} aria-label={`Vote: ${record.vote}`}>
                <img
                  className={styles.voteIcon}
                  src={VOTE_ICON[record.vote]}
                  alt={VOTE_ICON_ALT[record.vote] ?? `Vote: ${record.vote}`}
                />
                <span className={styles.voteLabel}>{record.vote}</span>
              </div>

              {/* Weight used */}
              <div className={styles.weightCell} aria-label={`Weight: ${formatTokenAmount(record.weight, decimals)}`}>
                {formatTokenAmount(record.weight, decimals)}
              </div>

              {/* Outcome badge */}
              <div
                className={styles.badgeCell}
                style={{ '--badge-color': STATE_BADGE_COLOR[p.state] } as React.CSSProperties}
                aria-label={`Outcome: ${p.state}`}
              >
                <span className={styles.badge}>{p.state}</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Pagination controls — shown only when the threshold is exceeded */}
      {!loading && isPaginated && (
        <nav className={styles.pagination} aria-label="Vote history pagination">
          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={currentPage <= 1}
            aria-label="Previous page"
          >
            ‹ Prev
          </button>
          <span className={styles.pageInfo} aria-live="polite">
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={currentPage >= totalPages}
            aria-label="Next page"
          >
            Next ›
          </button>
        </nav>
      )}

      {/* Total count */}
      {!loading && votedProposals.length > 0 && (
        <p className={styles.totalCount}>
          Showing {visibleRows.length} of {votedProposals.length} vote{votedProposals.length !== 1 ? 's' : ''}
        </p>
      )}
    </section>
  );
}

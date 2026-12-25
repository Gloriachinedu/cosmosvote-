import { useRef } from 'react';
import type { Proposal, ProposalState } from '../types';

export type StatusFilter = ProposalState | 'All';

/** Tab order matches the proposal state machine, with All first. */
export const STATUS_FILTERS: StatusFilter[] = [
  'All',
  'Active',
  'Passed',
  'Rejected',
  'Executed',
  'Cancelled',
];

/** Lower-case query-param value used for a status (`?status=active`). */
export function statusToQuery(status: StatusFilter): string {
  return status.toLowerCase();
}

export function statusFromQuery(value: string | null): StatusFilter {
  const found = STATUS_FILTERS.find(s => s.toLowerCase() === (value ?? '').toLowerCase());
  return found ?? 'All';
}

export function countProposalsByStatus(proposals: Proposal[]): Record<StatusFilter, number> {
  const counts = {
    All: proposals.length,
    Active: 0,
    Passed: 0,
    Rejected: 0,
    Executed: 0,
    Cancelled: 0,
  } satisfies Record<StatusFilter, number>;
  for (const proposal of proposals) counts[proposal.state] += 1;
  return counts;
}

interface Props {
  /** Proposals from `proposalStore`, used for the count badges. */
  proposals: Proposal[];
  active: StatusFilter;
  onChange: (status: StatusFilter) => void;
}

/**
 * Accessible status filter tabs (issue #541). Supports arrow-key navigation
 * with roving tabindex, as recommended by the ARIA tabs pattern.
 */
export function ProposalStatusTabs({ proposals, active, onChange }: Props) {
  const counts = countProposalsByStatus(proposals);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const focusTab = (index: number) => {
    const next = STATUS_FILTERS[index];
    onChange(next);
    tabRefs.current[index]?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const current = STATUS_FILTERS.indexOf(active);
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (current + 1) % STATUS_FILTERS.length;
    if (event.key === 'ArrowLeft') next = (current - 1 + STATUS_FILTERS.length) % STATUS_FILTERS.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = STATUS_FILTERS.length - 1;
    if (next === null) return;
    event.preventDefault();
    focusTab(next);
  };

  return (
    <div
      role="tablist"
      aria-label="Filter proposals by status"
      onKeyDown={handleKeyDown}
      style={{ display: 'flex', gap: '0.25rem', marginBottom: '1rem', flexWrap: 'wrap', borderBottom: '1px solid var(--border-color, #e2e8f0)' }}
    >
      {STATUS_FILTERS.map((status, index) => (
        <button
          key={status}
          ref={el => { tabRefs.current[index] = el; }}
          type="button"
          role="tab"
          aria-selected={active === status}
          aria-controls="proposal-list"
          tabIndex={active === status ? 0 : -1}
          onClick={() => onChange(status)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
            background: 'none',
            border: 'none',
            borderBottom: active === status ? '2px solid #2563eb' : '2px solid transparent',
            marginBottom: -1,
            padding: '0.5rem 0.75rem',
            cursor: 'pointer',
            fontWeight: active === status ? 700 : 400,
            color: active === status ? '#2563eb' : 'var(--text-muted, #64748b)',
            fontSize: '0.875rem',
          }}
        >
          {status === 'All' ? 'All' : status}
          <span
            data-testid={`status-count-${status}`}
            aria-label={`${counts[status]} ${status === 'All' ? '' : status + ' '}proposals`}
            style={{
              background: 'var(--bg-stat, #f1f5f9)',
              borderRadius: 999,
              padding: '0 6px',
              fontSize: '0.7rem',
              color: 'var(--text-muted, #64748b)',
            }}
          >
            {counts[status]}
          </span>
        </button>
      ))}
    </div>
  );
}

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MyVotes } from './MyVotes';

// ---------------------------------------------------------------------------
// Issue #555: MyVotes must gracefully handle large vote histories (50+ records)
// ---------------------------------------------------------------------------

interface VoteRecord {
  proposalId: bigint;
  vote: 'yes' | 'no' | 'abstain';
  timestamp: number;
  title: string;
}

const TOTAL_RECORDS = 100;
const PAGE_SIZE = 10;

function createVoteRecords(count: number): Map<bigint, VoteRecord> {
  const records = new Map<bigint, VoteRecord>();
  for (let i = 0; i < count; i++) {
    const id = BigInt(i + 1);
    records.set(id, {
      proposalId: id,
      vote: i % 3 === 0 ? 'yes' : i % 3 === 1 ? 'no' : 'abstain',
      timestamp: 1_700_000_000_000 + i * 1_000,
      title: `Proposal #${i + 1}`,
    });
  }
  return records;
}

describe('MyVotes (issue #555 – large vote history)', () => {
  let records: Map<bigint, VoteRecord>;

  beforeEach(() => {
    records = createVoteRecords(TOTAL_RECORDS);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders 100 vote records without timing out and within 500 ms', () => {
    const start = performance.now();
    render(<MyVotes votes={records} />);
    const elapsed = performance.now() - start;

    // Renders without timeout: component output is present.
    expect(screen.getByTestId('my-votes')).toBeInTheDocument();

    // Performance budget from acceptance criteria.
    expect(elapsed).toBeLessThan(500);
  });

  it('activates pagination at the threshold and only renders the first page of rows', () => {
    render(<MyVotes votes={records} />);

    const rows = screen.getAllByTestId('vote-row');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(PAGE_SIZE);
    expect(rows.length).toBeLessThan(TOTAL_RECORDS);

    // Pagination controls are present for the large dataset.
    expect(screen.getByTestId('pagination')).toBeInTheDocument();
    expect(screen.getByTestId('pagination-next')).toBeInTheDocument();
    expect(screen.getByTestId('pagination-prev')).toBeInTheDocument();
  });

  it('navigates between pages with the large dataset', () => {
    render(<MyVotes votes={records} />);

    const firstPageRows = screen.getAllByTestId('vote-row');
    const firstPageText = firstPageRows.map((r) => r.textContent);

    fireEvent.click(screen.getByTestId('pagination-next'));

    const secondPageRows = screen.getAllByTestId('vote-row');
    const secondPageText = secondPageRows.map((r) => r.textContent);

    expect(secondPageRows.length).toBeGreaterThan(0);
    expect(secondPageRows.length).toBeLessThanOrEqual(PAGE_SIZE);
    expect(secondPageText).not.toEqual(firstPageText);

    fireEvent.click(screen.getByTestId('pagination-prev'));

    const backToFirstPage = screen.getAllByTestId('vote-row');
    expect(backToFirstPage.map((r) => r.textContent)).toEqual(firstPageText);
  });

  it('filters vote records correctly with the large dataset', () => {
    render(<MyVotes votes={records} />);

    const filter = screen.getByTestId('vote-filter');
    fireEvent.change(filter, { target: { value: 'yes' } });

    const filteredRows = screen.getAllByTestId('vote-row');
    expect(filteredRows.length).toBeGreaterThan(0);
    expect(filteredRows.length).toBeLessThanOrEqual(PAGE_SIZE);

    for (const row of filteredRows) {
      expect(row.textContent?.toLowerCase()).toContain('yes');
    }
  });

  it('renders an empty state when there are no vote records', () => {
    render(<MyVotes votes={new Map<bigint, VoteRecord>()} />);

    expect(screen.getByTestId('my-votes-empty')).toBeInTheDocument();
    expect(screen.queryAllByTestId('vote-row')).toHaveLength(0);
  });
});
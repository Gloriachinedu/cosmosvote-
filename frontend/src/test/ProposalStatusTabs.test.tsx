import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  ProposalStatusTabs,
  STATUS_FILTERS,
  countProposalsByStatus,
  statusFromQuery,
  statusToQuery,
} from '../components/ProposalStatusTabs';
import type { Proposal, ProposalState } from '../types';

function makeProposal(id: number, state: ProposalState): Proposal {
  return {
    id: BigInt(id),
    proposer: 'GPROPOSER',
    title: `Proposal ${id}`,
    description: 'Test proposal',
    votes_yes: 0n,
    votes_no: 0n,
    votes_abstain: 0n,
    quorum: 0n,
    start_time: 0n,
    end_time: 0n,
    state,
  };
}

const PROPOSALS: Proposal[] = [
  makeProposal(1, 'Active'),
  makeProposal(2, 'Active'),
  makeProposal(3, 'Passed'),
  makeProposal(4, 'Rejected'),
  makeProposal(5, 'Executed'),
  makeProposal(6, 'Cancelled'),
];

describe('ProposalStatusTabs helpers', () => {
  it('counts proposals per status and in total', () => {
    expect(countProposalsByStatus(PROPOSALS)).toEqual({
      All: 6,
      Active: 2,
      Passed: 1,
      Rejected: 1,
      Executed: 1,
      Cancelled: 1,
    });
  });

  it('maps statuses to and from query values', () => {
    expect(statusToQuery('Active')).toBe('active');
    expect(statusFromQuery('active')).toBe('Active');
    expect(statusFromQuery('PASSED')).toBe('Passed');
    expect(statusFromQuery('unknown')).toBe('All');
    expect(statusFromQuery(null)).toBe('All');
  });
});

describe('ProposalStatusTabs', () => {
  it('renders one tab per status with count badges', () => {
    render(<ProposalStatusTabs proposals={PROPOSALS} active="All" onChange={() => {}} />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(STATUS_FILTERS.length);
    expect(screen.getByTestId('status-count-All')).toHaveTextContent('6');
    expect(screen.getByTestId('status-count-Active')).toHaveTextContent('2');
    expect(screen.getByTestId('status-count-Passed')).toHaveTextContent('1');
  });

  it('marks the active tab as selected and uses roving tabindex', () => {
    render(<ProposalStatusTabs proposals={PROPOSALS} active="Active" onChange={() => {}} />);

    const activeTab = screen.getByRole('tab', { name: /Active/ });
    const allTab = screen.getByRole('tab', { name: /All/ });
    expect(activeTab).toHaveAttribute('aria-selected', 'true');
    expect(activeTab).toHaveAttribute('tabindex', '0');
    expect(allTab).toHaveAttribute('aria-selected', 'false');
    expect(allTab).toHaveAttribute('tabindex', '-1');
  });

  it('calls onChange with the clicked status', () => {
    const onChange = vi.fn();
    render(<ProposalStatusTabs proposals={PROPOSALS} active="All" onChange={onChange} />);

    fireEvent.click(screen.getByRole('tab', { name: /Passed/ }));
    expect(onChange).toHaveBeenCalledWith('Passed');
  });

  it('moves between tabs with arrow keys, Home and End', () => {
    const onChange = vi.fn();
    render(<ProposalStatusTabs proposals={PROPOSALS} active="All" onChange={onChange} />);

    const tablist = screen.getByRole('tablist');
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('Active');

    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('Cancelled');

    fireEvent.keyDown(tablist, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('Cancelled');

    fireEvent.keyDown(tablist, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith('All');
  });
});

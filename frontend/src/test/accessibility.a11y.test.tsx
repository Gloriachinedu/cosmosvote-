import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

expect.extend(toHaveNoViolations);

/**
 * WCAG 2.1 AA rule tags used for every accessibility audit in this suite.
 */
const WCAG_21_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Builds a human-readable, CI-friendly report for axe violations so that
 * failures are actionable in the pipeline logs.
 */
function formatViolations(violations: Awaited<ReturnType<typeof axe>>['violations']): string {
  if (!violations || violations.length === 0) {
    return 'No accessibility violations found.';
  }

  const lines: string[] = [
    `Accessibility audit failed with ${violations.length} violation(s) at WCAG 2.1 AA:`,
    '',
  ];

  violations.forEach((violation, index) => {
    lines.push(`${index + 1}. [${violation.id}] (impact: ${violation.impact ?? 'unknown'})`);
    lines.push(`   Help: ${violation.help}`);
    lines.push(`   Description: ${violation.description}`);
    if (violation.helpUrl) {
      lines.push(`   More info: ${violation.helpUrl}`);
    }
    lines.push(`   Affected nodes (${violation.nodes.length}):`);
    violation.nodes.forEach((node) => {
      lines.push(`     - ${node.target.join(' ')}`);
      if (node.failureSummary) {
        lines.push(`       ${node.failureSummary.replace(/\n/g, '\n       ')}`);
      }
    });
    lines.push('');
  });

  return lines.join('\n');
}

/**
 * Runs axe against the given container using the WCAG 2.1 AA tag set and
 * asserts that there are zero violations. On failure, a descriptive report
 * is thrown so CI output clearly identifies each issue.
 */
async function expectNoA11yViolations(container: HTMLElement): Promise<void> {
  const results = await axe(container, {
    runOnly: {
      type: 'tag',
      values: WCAG_21_AA_TAGS,
    },
  });

  if (results.violations.length > 0) {
    throw new Error(formatViolations(results.violations));
  }

  expect(results).toHaveNoViolations();
}

// ---------------------------------------------------------------------------
// Mocks for data-fetching hooks / API modules used by the pages under test.
// These are intentionally lightweight so the audit focuses on markup.
// ---------------------------------------------------------------------------

const mockProposals = [
  {
    id: 'prop-1',
    title: 'Increase validator rewards',
    description: 'Proposal to increase validator rewards by 10%.',
    status: 'active',
    createdAt: '2024-01-01T00:00:00.000Z',
    endDate: '2024-02-01T00:00:00.000Z',
    votesFor: 120,
    votesAgainst: 30,
  },
  {
    id: 'prop-2',
    title: 'Reduce transaction fees',
    description: 'Proposal to reduce base transaction fees.',
    status: 'passed',
    createdAt: '2024-01-05T00:00:00.000Z',
    endDate: '2024-02-05T00:00:00.000Z',
    votesFor: 200,
    votesAgainst: 10,
  },
];

vi.mock('../hooks/useProposals', () => ({
  useProposals: () => ({
    proposals: mockProposals,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('../hooks/useProposal', () => ({
  useProposal: (id: string) => ({
    proposal: mockProposals.find((p) => p.id === id) ?? null,
    isLoading: false,
    error: null,
  }),
}));

vi.mock('../hooks/useCreateProposal', () => ({
  useCreateProposal: () => ({
    createProposal: vi.fn().mockResolvedValue({ id: 'prop-new' }),
    isSubmitting: false,
    error: null,
  }),
}));

// Import components after mocks are registered.
import ProposalList from '../components/ProposalList';
import ProposalDetailModal from '../components/ProposalDetailModal';
import CreateProposalForm from '../components/CreateProposalForm';

describe('Accessibility audit (WCAG 2.1 AA)', () => {
  beforeEach(() => {
    // Ensure a clean DOM between audits.
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('proposal list page has no WCAG 2.1 AA violations', async () => {
    const { container } = render(<ProposalList />);

    // Wait for list content to settle before auditing.
    await waitFor(() => {
      expect(screen.getByText('Increase validator rewards')).toBeInTheDocument();
    });

    await expectNoA11yViolations(container);
  });

  it('proposal detail modal has no WCAG 2.1 AA violations', async () => {
    const { container } = render(
      <ProposalDetailModal
        proposalId="prop-1"
        isOpen
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Increase validator rewards')).toBeInTheDocument();
    });

    await expectNoA11yViolations(container);
  });

  it('create proposal form has no WCAG 2.1 AA violations', async () => {
    const { container } = render(<CreateProposalForm />);

    await waitFor(() => {
      expect(screen.getByRole('form')).toBeInTheDocument();
    });

    await expectNoA11yViolations(container);
  });

  it('create proposal form with validation errors has no WCAG 2.1 AA violations', async () => {
    const user = userEvent.setup();
    const { container } = render(<CreateProposalForm />);

    // Trigger validation errors by submitting an empty form.
    const submitButton = screen.getByRole('button', { name: /submit|create/i });
    await user.click(submitButton);

    await waitFor(() => {
      // Error messaging should be announced and associated with fields.
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    });

    await expectNoA11yViolations(container);
  });
});
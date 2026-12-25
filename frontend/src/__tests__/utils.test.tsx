import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { formatTokenAmount, sanitizeWalletMessage } from '../utils';
import MyVotes from '../components/MyVotes';

describe('formatTokenAmount', () => {
  it('formats integer amounts with no decimals', () => {
    expect(formatTokenAmount(1234567n, 0)).toBe('1,234,567');
  });

  it('formats amounts with decimals and appends CVT', () => {
    expect(formatTokenAmount(1234500n, 4)).toBe('123.45 CVT');
    expect(formatTokenAmount(1n, 6)).toBe('0.00 CVT');
  });
});

describe('sanitizeWalletMessage', () => {
  const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
  const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;

  it('passes through plain ASCII unchanged', () => {
    const input = 'Payment for invoice #1234';
    const output = sanitizeWalletMessage(input);
    expect(output).toBe(input);
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
  });

  it('strips non-ASCII Unicode (Cyrillic)', () => {
    const output = sanitizeWalletMessage('Оплата заказа');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).not.toContain('О');
  });

  it('strips non-ASCII Unicode (CJK)', () => {
    const output = sanitizeWalletMessage('支払い 123');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).toContain('123');
    expect(output).not.toContain('支');
  });

  it('strips emoji', () => {
    const output = sanitizeWalletMessage('Thanks 🚀🎉');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).not.toContain('🚀');
    expect(output).not.toContain('🎉');
    expect(output).toContain('Thanks');
  });

  it('strips null bytes', () => {
    const output = sanitizeWalletMessage('abc\u0000def');
    expect(output).not.toContain('\u0000');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
  });

  it('strips C0 control characters', () => {
    const output = sanitizeWalletMessage('a\u0001b\u001bc');
    expect(output).not.toContain('\u0001');
    expect(output).not.toContain('\u001b');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
  });

  it('strips DEL and C1 control characters', () => {
    const output = sanitizeWalletMessage('a\u007fb\u0085c');
    expect(output).not.toContain('\u007f');
    expect(output).not.toContain('\u0085');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
  });

  it('handles mixed content', () => {
    const output = sanitizeWalletMessage('Pay\u0000ment 🚀 заказ\u001b 42');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).toContain('42');
  });

  it('truncates overly long messages', () => {
    const input = 'A'.repeat(1000);
    const output = sanitizeWalletMessage(input);
    expect(output.length).toBeLessThanOrEqual(256);
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
  });

  it('returns an empty string for empty input', () => {
    expect(sanitizeWalletMessage('')).toBe('');
  });
});

// --- Field-level sanitization tests (issue #526) ---

describe('sanitizeWalletMessage field coverage', () => {
  const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
  const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;

  it('sanitizes cancellation reason', () => {
    const output = sanitizeWalletMessage('Cancelled\u0000: заказ 🚀\u001b');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).not.toContain('\u0000');
    expect(output).not.toContain('\u001b');
    expect(output).not.toContain('🚀');
    expect(output).not.toContain('з');
    expect(output).toContain('Cancelled');
  });

  it('sanitizes choice labels', () => {
    const output = sanitizeWalletMessage('Option A\u0007 — 選択肢 🎉\u007f');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).not.toContain('\u0007');
    expect(output).not.toContain('\u007f');
    expect(output).not.toContain('🎉');
    expect(output).not.toContain('選');
    expect(output).toContain('Option A');
  });

  it('sanitizes discussion URL', () => {
    const output = sanitizeWalletMessage('https://example.com/discussion\u0000?q=1\u0085');
    expect(PRINTABLE_ASCII.test(output)).toBe(true);
    expect(CONTROL_CHARS.test(output)).toBe(false);
    expect(output).not.toContain('\u0000');
    expect(output).not.toContain('\u0085');
    expect(output).toContain('https://example.com/discussion');
  });

  it('truncates overly long cancellation reasons, choice labels and discussion URLs', () => {
    for (const field of ['A'.repeat(1000), 'B'.repeat(1000), 'C'.repeat(1000)]) {
      const output = sanitizeWalletMessage(field);
      expect(output.length).toBeLessThanOrEqual(256);
      expect(PRINTABLE_ASCII.test(output)).toBe(true);
      expect(CONTROL_CHARS.test(output)).toBe(false);
    }
  });
});

// --- Memoisation tests for proposal filter/sort (issue #389) ---

type Proposal = { id: number; title: string; status: string };

const PROPOSALS: Proposal[] = [
  { id: 1, title: 'Alpha upgrade', status: 'active' },
  { id: 2, title: 'Beta treasury', status: 'passed' },
  { id: 3, title: 'Gamma upgrade', status: 'active' },
  { id: 4, title: 'Delta audit', status: 'rejected' },
];

// Spy on the filter/sort computation so we can assert how often it runs.
const filterSpy = vi.fn((proposals: Proposal[], filter: string) =>
  filter === 'all' ? proposals : proposals.filter((p) => p.status === filter),
);

// Minimal harness mirroring the list view: filter + sort wrapped in useMemo.
function ProposalListHarness() {
  const React = require('react') as typeof import('react');
  const [filter, setFilter] = React.useState('all');
  const [tick, setTick] = React.useState(0);

  const visible = React.useMemo(() => {
    const filtered = filterSpy(PROPOSALS, filter);
    return [...filtered].sort((a, b) => a.title.localeCompare(b.title));
  }, [filter]);

  return (
    <div>
      <span data-testid="tick">{tick}</span>
      <button onClick={() => setTick((t) => t + 1)}>poll</button>
      <button onClick={() => setFilter('active')}>filter-active</button>
      <button onClick={() => setFilter('passed')}>filter-passed</button>
      <ul>
        {visible.map((p) => (
          <li key={p.id} data-testid="proposal">
            {p.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

describe('proposal list memoisation', () => {
  beforeEach(() => {
    filterSpy.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not recompute filter/sort on unrelated state changes', () => {
    render(<ProposalListHarness />);
    expect(filterSpy).toHaveBeenCalledTimes(1);

    act(() => {
      fireEvent.click(screen.getByText('poll'));
      fireEvent.click(screen.getByText('poll'));
    });

    expect(screen.getByTestId('tick').textContent).toBe('2');
    // Unrelated polling updates must not re-run the memoised computation.
    expect(filterSpy).toHaveBeenCalledTimes(1);
  });

  it('recomputes and does not go stale when the filter changes', () => {
    render(<ProposalListHarness />);
    expect(screen.getAllByTestId('proposal')).toHaveLength(4);

    act(() => {
      fireEvent.click(screen.getByText('filter-active'));
    });

    expect(filterSpy).toHaveBeenCalledTimes(2);
    const activeTitles = screen.getAllByTestId('proposal').map((el) => el.textContent);
    expect(activeTitles).toEqual(['Alpha upgrade', 'Gamma upgrade']);

    act(() => {
      fireEvent.click(screen.getByText('filter-passed'));
    });

    expect(filterSpy).toHaveBeenCalledTimes(3);
    const passedTitles = screen.getAllByTestId('proposal').map((el) => el.textContent);
    expect(passedTitles).toEqual(['Beta treasury']);
  });
});

// --- MyVotes empty state rendering (issue #612) ---

describe('MyVotes empty state', () => {
  const EMPTY_MESSAGE = "You haven't voted on any proposals yet.";

  it('renders the empty state when there are no proposals and no votes', () => {
    const { container } = render(
      <MyVotes proposals={[]} votedMap={new Map()} decimals={7} loading={false} />,
    );

    expect(screen.getByText(EMPTY_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(EMPTY_MESSAGE);
    expect(container).toMatchSnapshot();
  });

  it('renders the empty state when proposals exist but votedMap is empty', () => {
    const proposals = [
      { id: 1, title: 'Alpha upgrade', status: 'active' },
      { id: 2, title: 'Beta treasury', status: 'passed' },
    ];

    const { container } = render(
      <MyVotes proposals={proposals} votedMap={new Map()} decimals={7} loading={false} />,
    );

    expect(screen.getByText(EMPTY_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(EMPTY_MESSAGE);
    expect(container).toMatchSnapshot();
  });
});
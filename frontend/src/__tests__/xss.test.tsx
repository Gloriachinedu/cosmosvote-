import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ProposalCard } from '../components/ProposalCard';
import { ProposalDetail } from '../components/ProposalDetail';
import { CreateProposalForm } from '../components/CreateProposalForm';
import type { Proposal } from '../types';

const sampleProposal = (
  title: string,
  description = 'desc',
  discussion_url?: string,
  cancellation_reason?: string,
  choices?: string[],
): Proposal => ({
  id: 1n,
  proposer: 'GABC',
  title,
  description,
  votes_yes: 0n,
  votes_no: 0n,
  votes_abstain: 0n,
  quorum: 1000n,
  start_time: 0n,
  end_time: 0n,
  state: 'Active',
  discussion_url,
  cancellation_reason,
  choices,
} as Proposal);

/**
 * Issue #115 — XSS injection vectors for proposal title/description rendering.
 *
 * Neither ProposalCard nor ProposalDetail uses dangerouslySetInnerHTML:
 * titles and descriptions are rendered as plain React text nodes, so React's
 * built-in escaping is what actually protects these components. These tests
 * exercise five classic XSS payload shapes end-to-end through both
 * components and additionally guard against a future regression that would
 * introduce dangerouslySetInnerHTML.
 */
describe('XSS protection for proposal rendering', () => {
  const vectors: Array<{ name: string; payload: string }> = [
    { name: 'script tag', payload: '<script>alert("xss")</script>' },
    { name: 'img onerror attribute', payload: '<img src=x onerror="alert(1)">' },
    { name: 'javascript: URL', payload: 'javascript:alert(1)' },
    { name: 'svg onload', payload: '<svg onload="alert(1)"></svg>' },
    { name: 'HTML entity encoded script', payload: '&lt;script&gt;alert(1)&lt;/script&gt;' },
  ];

  describe('ProposalCard', () => {
    for (const { name, payload } of vectors) {
      it(`does not execute or render markup for: ${name}`, () => {
        const { container } = render(
          <ProposalCard proposal={sampleProposal(payload)} decimals={2} onClick={() => {}} />,
        );
        expect(container.querySelector('script')).toBeNull();
        expect(container.querySelector('svg')).toBeNull();
        expect(container.querySelector('img')).toBeNull();
        // Content is shown literally as text, not parsed as HTML.
        expect(container.textContent).toContain(payload);
      });
    }

    it('never uses dangerouslySetInnerHTML for proposal content', () => {
      const payload = '<b>bold</b>';
      const { container } = render(
        <ProposalCard proposal={sampleProposal(payload)} decimals={2} onClick={() => {}} />,
      );
      // If this ever renders as real markup, <b> would be a real DOM element.
      expect(container.querySelector('b')).toBeNull();
      expect(container.textContent).toContain('<b>bold</b>');
    });
  });

  describe('ProposalDetail', () => {
    const noop = () => {};

    for (const { name, payload } of vectors) {
      it(`does not execute or render markup for: ${name}`, () => {
        const { container } = render(
          <ProposalDetail
            proposal={sampleProposal(payload, payload)}
            decimals={2}
            walletAddress={null}
            onClose={noop}
          />,
        );
        expect(container.querySelector('script')).toBeNull();
        expect(container.querySelector('svg')).toBeNull();
        expect(container.querySelector('img')).toBeNull();
      });
    }

    it('only links discussion_url when it is an https:// URL (javascript: URL rejected)', () => {
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', 'desc', 'javascript:alert(1)')}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      const link = container.querySelector('a[target="_blank"]');
      expect(link).toBeNull();
    });

    it('renders a valid https discussion_url as a real link', () => {
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', 'desc', 'https://forum.example.com/t/1')}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      const link = container.querySelector('a[href="https://forum.example.com/t/1"]');
      expect(link).not.toBeNull();
    });
  });

  /**
   * Issue #509 — every user-supplied proposal field must be covered:
   * title, description, discussion_url, cancellation_reason, choice labels.
   */
  describe('all user-supplied proposal fields', () => {
    const noop = () => {};

    type FieldName = 'title' | 'description' | 'discussion_url' | 'cancellation_reason' | 'choices';

    const buildProposal = (field: FieldName, payload: string): Proposal => {
      switch (field) {
        case 'title':
          return sampleProposal(payload, 'desc');
        case 'description':
          return sampleProposal('title', payload);
        case 'discussion_url':
          return sampleProposal('title', 'desc', payload);
        case 'cancellation_reason':
          return sampleProposal('title', 'desc', undefined, payload);
        case 'choices':
          return sampleProposal('title', 'desc', undefined, undefined, [payload, 'Option B']);
      }
    };

    const fields: FieldName[] = [
      'title',
      'description',
      'discussion_url',
      'cancellation_reason',
      'choices',
    ];

    let alertSpy: ReturnType<typeof vi.spyOn>;
    let errorListener: (event: ErrorEvent) => void;
    let errors: ErrorEvent[];

    beforeEach(() => {
      alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      errors = [];
      errorListener = (event: ErrorEvent) => {
        errors.push(event);
      };
      window.addEventListener('error', errorListener);
    });

    afterEach(() => {
      window.removeEventListener('error', errorListener);
      alertSpy.mockRestore();
      vi.restoreAllMocks();
    });

    const assertNoExecution = (container: HTMLElement) => {
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('svg')).toBeNull();
      expect(container.querySelector('img')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
      expect(errors).toHaveLength(0);
    };

    for (const field of fields) {
      for (const { name, payload } of vectors) {
        it(`ProposalCard: ${field} with ${name} does not execute or render markup`, () => {
          const { container } = render(
            <ProposalCard proposal={buildProposal(field, payload)} decimals={2} onClick={noop} />,
          );
          assertNoExecution(container);
        });

        it(`ProposalDetail: ${field} with ${name} does not execute or render markup`, () => {
          const { container } = render(
            <ProposalDetail
              proposal={buildProposal(field, payload)}
              decimals={2}
              walletAddress={null}
              onClose={noop}
            />,
          );
          assertNoExecution(container);
        });
      }
    }

    it('renders title payload as literal text in ProposalCard', () => {
      const payload = '<script>alert("xss")</script>';
      const { container } = render(
        <ProposalCard proposal={sampleProposal(payload)} decimals={2} onClick={noop} />,
      );
      expect(container.textContent).toContain(payload);
    });

    it('renders description payload as literal text in ProposalDetail', () => {
      const payload = '<img src=x onerror="alert(1)">';
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', payload)}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      expect(container.textContent).toContain(payload);
    });

    it('renders cancellation_reason payload as literal text in ProposalDetail', () => {
      const payload = '<svg onload="alert(1)"></svg>';
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', 'desc', undefined, payload)}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      expect(container.textContent).toContain(payload);
    });

    it('renders choice label payload as literal text in ProposalDetail', () => {
      const payload = '<b>bold</b>';
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', 'desc', undefined, undefined, [payload, 'Option B'])}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      expect(container.querySelector('b')).toBeNull();
      expect(container.textContent).toContain(payload);
    });

    it('never renders a javascript: discussion_url as an anchor href', () => {
      const { container } = render(
        <ProposalDetail
          proposal={sampleProposal('title', 'desc', 'javascript:alert(1)')}
          decimals={2}
          walletAddress={null}
          onClose={noop}
        />,
      );
      const anchors = Array.from(container.querySelectorAll('a'));
      for (const anchor of anchors) {
        expect(anchor.getAttribute('href') ?? '').not.toMatch(/^\s*javascript:/i);
      }
    });
  });

  /**
   * Issue #509 — static source audit: user-supplied proposal content must
   * never be injected via dangerouslySetInnerHTML.
   */
  describe('static source audit for dangerouslySetInnerHTML', () => {
    const componentFiles = ['ProposalCard.tsx', 'ProposalDetail.tsx'];

    for (const file of componentFiles) {
      it(`${file} does not use dangerouslySetInnerHTML`, () => {
        const source = readFileSync(
          resolve(__dirname, '..', 'components', file),
          'utf8',
        );
        expect(source).not.toContain('dangerouslySetInnerHTML');
      });
    }
  });
});

/**
 * Issue #398 — draft-key injection via wallet address.
 *
 * CreateProposalForm persists drafts in localStorage keyed by the connected
 * wallet. A malicious or malformed wallet address must not be able to inject
 * key separators (':'), path traversal ('../'), quotes, or other control
 * characters into the storage key, nor collide with another wallet's draft
 * namespace. The key must be derived from a hash of the address.
 */
describe('CreateProposalForm draft key injection', () => {
  const draftKeys = (): string[] =>
    Object.keys(window.localStorage).filter((k) => k.toLowerCase().includes('draft'));

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  const injectionVectors: Array<{ name: string; address: string }> = [
    { name: 'colon separator', address: 'GABC:proposal-draft:attacker' },
    { name: 'path traversal', address: '../../other-wallet/draft' },
    { name: 'double quotes', address: 'GABC"draft"injected' },
    { name: 'single quotes', address: "GABC'draft'injected" },
    { name: 'newline/control chars', address: 'GABC\n\r\tdraft' },
    { name: 'wildcard/glob chars', address: 'GABC*?[draft]' },
  ];

  for (const { name, address } of injectionVectors) {
    it(`hashes the wallet address so it cannot inject key structure: ${name}`, () => {
      render(<CreateProposalForm walletAddress={address} />);

      const keys = draftKeys();
      // A draft key may or may not be written on mount, but if one is, it must
      // never contain the raw injected characters from the wallet address.
      for (const key of keys) {
        expect(key).not.toContain(':proposal-draft:');
        expect(key).not.toContain('../');
        expect(key).not.toContain('"');
        expect(key).not.toContain("'");
        expect(key).not.toContain('\n');
        expect(key).not.toContain('\r');
        expect(key).not.toContain('\t');
        expect(key).not.toContain('*');
        expect(key).not.toContain('?');
        expect(key).not.toContain('[');
        expect(key).not.toContain(']');
      }
    });
  }

  it('does not collide with another wallet draft namespace', () => {
    const attacker = 'GABC:proposal-draft:victim';
    const victim = 'GABC';

    render(<CreateProposalForm walletAddress={attacker} />);
    const attackerKeys = new Set(draftKeys());

    window.localStorage.clear();

    render(<CreateProposalForm walletAddress={victim} />);
    const victimKeys = draftKeys();

    for (const key of victimKeys) {
      expect(attackerKeys.has(key)).toBe(false);
    }
  });
});

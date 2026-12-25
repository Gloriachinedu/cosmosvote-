import { useState, useEffect, useCallback } from 'react';
import type { Proposal, ProposalState } from '../types';
import { formatTokenAmount } from '../utils';
import { useI18n } from '../i18n/I18nContext';
import styles from './ProposalCard.module.css';

const STATE_COLORS: Record<ProposalState, string> = {
  Active: 'var(--color-state-active)',
  Passed: 'var(--color-state-passed)',
  Rejected: 'var(--color-state-rejected)',
  Executed: 'var(--color-state-executed)',
  Cancelled: 'var(--color-state-cancelled)',
};

interface Props {
  proposal: Proposal;
  decimals: number;
  onClick: (e?: React.MouseEvent | React.KeyboardEvent) => void;
  /**
   * Optional inline styles supplied by the virtualiser (e.g. absolute
   * positioning / transform). Merged over the card's base styles.
   */
  style?: React.CSSProperties;
  /**
   * Optional callback ref used by the virtualiser to measure the row height.
   * Forwarded to the underlying <article> element.
   */
  measureRef?: (el: HTMLElement | null) => void;
}

function formatDate(ts: bigint): string {
  return new Date(Number(ts) * 1000).toLocaleDateString();
}

function totalVotes(p: Proposal): bigint {
  return p.votes_yes + p.votes_no + p.votes_abstain;
}

function quorumPct(p: Proposal): number {
  if (p.quorum === 0n) return 0;
  return Math.min(100, Number((totalVotes(p) * 100n) / p.quorum));
}

/**
 * Returns a human-readable countdown string for the given Unix timestamp (seconds).
 * Returns null if the timestamp is in the past (i.e. voting has ended).
 */
function getCountdown(
  endTimeSec: bigint,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string | null {
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = Number(endTimeSec) - nowSec;
  if (diffSec <= 0) return null;

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);

  const parts: string[] = [];
  if (days > 0) parts.push(t('proposal.countdown.days', { count: days }));
  if (hours > 0) parts.push(t('proposal.countdown.hours', { count: hours }));
  if (days === 0) parts.push(t('proposal.countdown.minutes', { count: minutes })); // show minutes only when < 1 day
  return t('proposal.countdown.remaining', { time: parts.join(' ') });
}

/**
 * CountdownTimer renders a live countdown for Active proposals.
 * Updates every 60 seconds and announces time remaining to screen readers via aria-live.
 */
function CountdownTimer({ endTime }: { endTime: bigint }) {
  const { t } = useI18n();
  const [countdown, setCountdown] = useState<string | null>(() => getCountdown(endTime, t));

  useEffect(() => {
    // Refresh immediately on mount, then every 60 s
    const tick = () => setCountdown(getCountdown(endTime, t));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [endTime, t]);

  if (countdown === null) {
    return (
      <span
        aria-live="polite"
        aria-label={t('proposal.votingEnded')}
        style={{ color: 'var(--color-state-rejected, #dc2626)', fontWeight: 600 }}
      >
        {t('proposal.votingEnded')}
      </span>
    );
  }

  return (
    <span
      aria-live="polite"
      aria-label={t('proposal.timeRemaining', { time: countdown })}
      title={t('proposal.votingEnds', { date: formatDate(endTime) })}
    >
      <span aria-hidden="true">⏱</span> {countdown}
    </span>
  );
}

/**
 * CopyButton copies the given text to the clipboard, falling back to
 * document.execCommand('copy') for environments without the Clipboard API.
 */
function CopyButton({
  text,
  label,
  title,
  className,
}: {
  text: string;
  label: string;
  title: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      // Prevent the card's onClick from opening the detail view
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Fallback: create a temporary input for environments without clipboard API
        const input = document.createElement('input');
        input.value = text;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    },
    [text],
  );

  return (
    <button
      type="button"
      onClick={handleCopy}
      onKeyDown={e => {
        // Prevent card activation when pressing Enter/Space on this button
        e.stopPropagation();
      }}
      aria-label={label}
      title={copied ? 'Copied!' : title}
      className={className}
    >
      <span aria-hidden="true">{copied ? '✓' : '📋'}</span>
    </button>
  );
}

export function ProposalCard({ proposal: p, decimals, onClick }: Props) {
  const { t } = useI18n();
  const color = STATE_COLORS[p.state];
  const pct = quorumPct(p);
  const quorumMet = p.quorum > 0n && totalVotes(p) >= p.quorum;

  // Controls the 2-second copy-confirmation toast
  const [copied, setCopied] = useState(false);

  const handleCopyLink = useCallback(
    async (e: React.MouseEvent) => {
      // Prevent the card's onClick from opening the detail view
      e.stopPropagation();
      const url = buildProposalUrl(p.id);
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        // Fallback: create a temporary input for environments without clipboard API
        const input = document.createElement('input');
        input.value = url;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    },
    [p.id],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick(e);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const cards = Array.from(document.querySelectorAll<HTMLElement>('.proposal-card'));
      const idx = cards.indexOf(e.currentTarget as HTMLElement);
      const next = e.key === 'ArrowDown' ? cards[idx + 1] : cards[idx - 1];
      if (next) next.focus();
    }
  };

  // Combine the forwarded ref (from the virtualiser) with the optional
  // measureRef callback so both receive the underlying DOM node.
  const setRef = useCallback(
    (el: HTMLElement | null) => {
      if (typeof ref === 'function') {
        ref(el);
      } else if (ref) {
        (ref as React.MutableRefObject<HTMLElement | null>).current = el;
      }
      measureRef?.(el);
    },
    [ref, measureRef],
  );

  return (
    <article
      ref={setRef}
      className="proposal-card"
      onClick={onClick}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      role="button"
      aria-label={t('proposal.cardAriaLabel', { id: String(p.id), title: p.title })}
      className="motion-card"
      style={{
        border: `1px solid ${color}`,
        borderRadius: 8,
        padding: '1rem',
        cursor: 'pointer',
        background: 'var(--bg-card)',
        outline: 'none',
        position: 'relative',
        ...style,
      }}
      onMouseEnter={e => (e.currentTarget.style.boxShadow = `0 4px 12px ${color}44`)}
      onMouseLeave={e => (e.currentTarget.style.boxShadow = 'none')}
      onFocus={e => (e.currentTarget.style.boxShadow = `0 0 0 3px ${color}44`)}
      onBlur={e => (e.currentTarget.style.boxShadow = 'none')}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--text-primary)' }}>
          #{String(p.id)} — {p.title}
        </h3>

        {/* Row: state badge + copy-link button */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
          <span
            style={{
              background: color,
              color: '#fff',
              borderRadius: 4,
              padding: '2px 8px',
              fontSize: '0.75rem',
              whiteSpace: 'nowrap',
            }}
          >
            {p.state}
          </span>

          {/* Copy link button — Issue #30 */}
          <div style={{ position: 'relative' }}>
            <CopyToast visible={copied} />
            <button
              type="button"
              onClick={handleCopyLink}
              onKeyDown={e => {
                // Prevent card activation when pressing Enter/Space on this button
                e.stopPropagation();
              }}
              aria-label={t('proposal.copyLinkAriaLabel', { id: String(p.id) })}
              title={t('proposal.copyLinkTitle')}
              style={{
                background: 'none',
                border: '1px solid var(--border-color, #334155)',
                borderRadius: 4,
                padding: '2px 6px',
                cursor: 'pointer',
                fontSize: '0.9rem',
                lineHeight: 1.4,
                color: 'var(--text-muted)',
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <span aria-hidden="true">🔗</span>
            </button>
          </div>
        </div>
      </div>

      {/* Proposer address row — Issue #390 / #542 */}
      <div className={styles.addressRow}>
        <a
          href={`/proposer/${p.proposer}`}
          className={styles.address}
          title={p.proposer}
          aria-label={`View all proposals by proposer ${p.proposer}`}
          onClick={e => {
            // Navigate in-app to the proposer profile page instead of the explorer
            e.stopPropagation();
            e.preventDefault();
            window.history.pushState({}, '', `/proposer/${p.proposer}`);
            window.dispatchEvent(new PopStateEvent('popstate'));
          }}
          onKeyDown={e => {
            // Prevent card activation when pressing Enter/Space on this link
            e.stopPropagation();
          }}
        >
          {maskAddress(p.proposer)}
        </a>
        <CopyButton
          text={p.proposer}
          label={`Copy proposer address ${p.proposer}`}
          title="Copy proposer address"
          className={styles.copyButton}
        />
      </div>

      <p
        style={{
          margin: '0.5rem 0',
          color: 'var(--text-secondary)',
          fontSize: '0.875rem',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {p.description}
      </p>

      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
        {p.state === 'Active' ? (
          <CountdownTimer endTime={p.end_time} />
        ) : (
          <>{t('proposal.ended', { date: formatDate(p.end_time) })}</>
        )}
        {' '}· {t('proposal.quorum', { amount: formatTokenAmount(p.quorum, decimals) })}
      </div>

      {/* Quorum progress bar — Issue #544 */}
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('proposal.quorumProgress', { pct })}
        style={{
          background: 'var(--border-color)',
          borderRadius: 4,
          height: 6,
          overflow: 'hidden',
        }}
      >
        <div
          className="motion-progress"
          style={{
            background: quorumMet ? 'var(--color-state-passed, #16a34a)' : color,
            width: `${pct}%`,
            height: '100%',
            borderRadius: 4,
          }}
        />
      </div>
      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>
        {t('proposal.quorumProgress', { pct })}
        {quorumMet && (
          <span
            style={{ color: 'var(--color-state-passed, #16a34a)', fontWeight: 600, marginLeft: 4 }}
          >
            ✓ {t('proposal.quorumMet', { defaultValue: 'Quorum met' })}
          </span>
        )}
        {' '}· ✅ {formatTokenAmount(p.votes_yes, decimals)} · ❌{' '}
        {formatTokenAmount(p.votes_no, decimals)} · ⬜ {formatTokenAmount(p.votes_abstain, decimals)}
      </div>
    </article>
  );
}

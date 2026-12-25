import { useMemo } from 'react';
import type { Proposal, VoteRecord } from '../types';
import { formatTokenAmount } from '../utils';
import { DelegationPanel } from './DelegationPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { MyVotes } from './MyVotes';
import { NotificationPreferences } from './NotificationPreferences';

interface Props {
  walletAddress: string;
  tokenBalance: bigint | null;
  decimals: number;
  proposals: Proposal[];
  votedMap: Map<bigint, VoteRecord>;
  onCreateProposal: () => void;
  onDisconnect: () => void;
  /** True while vote history is loading (e.g. fetching has_voted for all proposals). */
  loadingVotes?: boolean;
}

const VOTE_ICON: Record<string, string> = { Yes: '✅', No: '❌', Abstain: '⬜' };

const BADGE_THRESHOLD = 0.5;

function buildBadgeSvg(address: string, scorePct: number, votedCount: number, totalCount: number): string {
  const shortAddr = `${address.slice(0, 8)}…${address.slice(-6)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e3a8a"/>
      <stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
  </defs>
  <rect width="480" height="240" rx="16" fill="url(#bg)"/>
  <circle cx="72" cy="120" r="44" fill="#fbbf24"/>
  <text x="72" y="132" font-size="40" text-anchor="middle">🏅</text>
  <text x="140" y="72" fill="#ffffff" font-size="22" font-family="sans-serif" font-weight="700">Governance Participation</text>
  <text x="140" y="104" fill="#bfdbfe" font-size="14" font-family="sans-serif">Active Voter Certificate</text>
  <text x="140" y="146" fill="#ffffff" font-size="32" font-family="sans-serif" font-weight="700">${scorePct}%</text>
  <text x="140" y="172" fill="#bfdbfe" font-size="13" font-family="sans-serif">${votedCount} of ${totalCount} proposals voted</text>
  <text x="140" y="204" fill="#93c5fd" font-size="12" font-family="monospace">${shortAddr}</text>
</svg>`;
}

export function UserDashboard({
  walletAddress,
  tokenBalance,
  decimals,
  proposals,
  votedMap,
  onCreateProposal,
  onDisconnect,
  loadingVotes = false,
}: Props) {
  const active = proposals.filter(p => p.state === 'Active');
  const voted = proposals.filter(p => votedMap.has(p.id));
  const unvoted = active.filter(p => !votedMap.has(p.id));

  // Participation score: proposals voted on / total proposals while token was held.
  // Recomputed whenever `proposals` or `votedMap` change.
  const participation = useMemo(() => {
    const total = proposals.length;
    const votedCount = proposals.filter(p => votedMap.has(p.id)).length;
    const score = total > 0 ? votedCount / total : 0;
    return { total, votedCount, score, scorePct: Math.round(score * 100) };
  }, [proposals, votedMap]);

  const showBadge = participation.total > 0 && participation.score > BADGE_THRESHOLD;

  const shareLink = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'dashboard');
    url.searchParams.set('address', walletAddress);
    url.searchParams.set('participation', String(participation.scorePct));
    return url.toString();
  }, [walletAddress, participation.scorePct]);

  const handleCopyLink = () => {
    if (shareLink && typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(shareLink);
    }
  };

  const handleDownloadBadge = () => {
    const svg = buildBadgeSvg(walletAddress, participation.scorePct, participation.votedCount, participation.total);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `governance-badge-${walletAddress.slice(0, 8)}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <aside
      aria-label="User dashboard"
      style={{
        background: '#fff',
        border: '1px solid #e2e8f0',
        borderRadius: 10,
        padding: '1.25rem',
        marginBottom: '1.5rem',
      }}
    >
      {/* Wallet summary */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
        <div>
          <div style={{ fontSize: '0.7rem', color: '#64748b', marginBottom: 2 }}>Connected wallet</div>
          <code style={{ fontSize: '0.8rem', color: '#1e293b' }}>
            {walletAddress.slice(0, 8)}…{walletAddress.slice(-6)}
          </code>
          {tokenBalance !== null && (
            <div style={{ marginTop: 4, fontWeight: 700, fontSize: '1.1rem', color: '#2563eb' }}>
              {formatTokenAmount(tokenBalance, decimals)}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            onClick={onCreateProposal}
            aria-label="Create a new proposal"
            style={{
              background: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: 6,
              padding: '0.4rem 0.75rem',
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            + New Proposal
          </button>
          <button
            onClick={onDisconnect}
            aria-label="Disconnect wallet"
            style={{
              background: 'transparent',
              color: '#64748b',
              border: '1px solid #d1d5db',
              borderRadius: 6,
              padding: '0.4rem 0.75rem',
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            Disconnect
          </button>
        </div>
      </div>

      {/* Stats row */}
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {[
          { label: 'Active proposals', value: active.length, color: '#2563eb' },
          { label: 'You voted', value: voted.length, color: '#16a34a' },
          { label: 'Awaiting your vote', value: unvoted.length, color: '#d97706' },
        ].map(({ label, value, color }) => (
          <div
            key={label}
            style={{
              flex: '1 1 100px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              padding: '0.5rem 0.75rem',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '1.25rem', fontWeight: 700, color }}>{value}</div>
            <div style={{ fontSize: '0.7rem', color: '#64748b' }}>{label}</div>
          </div>
        ))}
      </div>

      {/* Governance participation badge */}
      {showBadge && (
        <div
          role="status"
          aria-label="Governance participation badge"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            background: 'linear-gradient(135deg, #1e3a8a, #2563eb)',
            color: '#fff',
            borderRadius: 10,
            padding: '0.75rem 1rem',
            marginBottom: '1rem',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: 44,
              height: 44,
              borderRadius: '50%',
              background: '#fbbf24',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '1.4rem',
              flexShrink: 0,
            }}
          >
            🏅
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>Active Voter Certificate</div>
            <div style={{ fontSize: '0.75rem', color: '#bfdbfe' }}>
              {participation.scorePct}% participation — {participation.votedCount} of {participation.total} proposals voted
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
              <button
                onClick={handleCopyLink}
                aria-label="Copy shareable badge link"
                style={{
                  background: 'rgba(255,255,255,0.15)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,0.4)',
                  borderRadius: 6,
                  padding: '0.25rem 0.6rem',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                }}
              >
                🔗 Copy link
              </button>
              <button
                onClick={handleDownloadBadge}
                aria-label="Download badge image"
                style={{
                  background: 'rgba(255,255,255,0.15)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,0.4)',
                  borderRadius: 6,
                  padding: '0.25rem 0.6rem',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                }}
              >
                ⬇️ Download image
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Voted items */}
      {voted.length > 0 && (
        <div>
          <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#475569', marginBottom: '0.4rem' }}>
            Your votes
          </div>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {voted.slice(0, 5).map(p => {
              const record = votedMap.get(p.id);
              return (
                <li
                  key={String(p.id)}
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: '#374151' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '70%' }}>
                    #{String(p.id)} {p.title}
                  </span>
                  <span>{record ? VOTE_ICON[record.vote] : ''} {record?.vote}</span>
                </li>
              );
            })}
            {voted.length > 5 && (
              <li style={{ fontSize: '0.75rem', color: '#94a3b8' }}>+{voted.length - 5} more</li>
            )}
          </ul>
        </div>
      )}

      {/* Nudge to vote on active proposals */}
      {unvoted.length > 0 && (
        <div
          role="note"
          style={{
            marginTop: '0.75rem',
            padding: '0.5rem 0.75rem',
            background: '#fffbeb',
            border: '1px solid #fde68a',
            borderRadius: 6,
            fontSize: '0.78rem',
            color: '#92400e',
          }}
        >
          🔔 You have {unvoted.length} active proposal{unvoted.length > 1 ? 's' : ''} you haven't voted on yet.
        </div>
      )}

      {/* Vote history */}
      <MyVotes walletAddress={walletAddress} votedMap={votedMap} proposals={proposals} loading={loadingVotes} />

      {/* Delegation management */}
      <ErrorBoundary><DelegationPanel walletAddress={walletAddress} /></ErrorBoundary>

      {/* Notification preferences */}
      <NotificationPreferences walletAddress={walletAddress} />
    </aside>
  );
}

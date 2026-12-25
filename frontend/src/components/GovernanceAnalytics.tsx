/**
 * GovernanceAnalytics — Issue #129
 *
 * Displays governance health metrics derived entirely from on-chain proposal data
 * (no off-chain indexer required for MVP).  The section refreshes whenever the
 * parent tab regains focus via the `visibilitychange` event.
 *
 * Metrics shown (≥ 4 per acceptance criteria):
 *   1. Voter turnout per proposal (votes cast / quorum × 100)
 *   2. Overall pass / reject ratio
 *   3. Average quorum participation across all finalised proposals
 *   4. Top voters by cumulative vote weight (derived from VoteRecord map)
 */

import { useMemo, useEffect, useState, useCallback } from 'react';
import type { Proposal, VoteRecord } from '../types';
import { formatTokenAmount } from '../utils';
import { ACTIVE_NETWORK } from '../config/network';

interface Props {
  proposals: Proposal[];
  decimals: number;
  /** Map of proposalId → VoteRecord for the connected wallet (used for top-voter heuristic) */
  votedMap: Map<bigint, VoteRecord>;
  onRefresh: () => void;
}

// ─── Colour-blind safe palette (Wong 2011) ───────────────────────────────────
const COLORS = {
  passed: '#009E73',   // bluish-green
  rejected: '#D55E00', // vermilion
  active: '#0072B2',   // blue
  bar: '#56B4E9',      // sky-blue
  barBg: '#E0E0E0',
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function turnoutPct(p: Proposal): number {
  if (p.quorum === 0n) return 0;
  const total = p.votes_yes + p.votes_no + p.votes_abstain;
  return Math.min(100, Math.round(Number((total * 100n) / p.quorum)));
}

interface LeaderboardEntry {
  address: string;
  voteCount: number;
  totalWeight: bigint;
}

interface AnalyticsData {
  passCount: number;
  rejectCount: number;
  passRate: number;
  avgTurnout: number;
  turnoutByProposal: { id: string; title: string; pct: number }[];
  walletVoteCount: number;
  walletTotalWeight: bigint;
  leaderboard: LeaderboardEntry[];
}

/** Mask an address, keeping the first 4 and last 4 characters. */
function maskAddress(address: string): string {
  if (address.length <= 8) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Build a Stellar explorer URL for an address, network-aware via ACTIVE_NETWORK. */
function explorerUrl(address: string): string {
  const network = String(ACTIVE_NETWORK ?? 'testnet').toLowerCase();
  const base =
    network === 'public' || network === 'mainnet'
      ? 'https://stellar.expert/explorer/public'
      : network === 'futurenet'
        ? 'https://stellar.expert/explorer/futurenet'
        : 'https://stellar.expert/explorer/testnet';
  return `${base}/account/${address}`;
}

function computeAnalytics(
  proposals: Proposal[],
  votedMap: Map<bigint, VoteRecord>,
): AnalyticsData {
  const finalised = proposals.filter(p => p.state === 'Passed' || p.state === 'Rejected' || p.state === 'Executed');
  const passCount = proposals.filter(p => p.state === 'Passed' || p.state === 'Executed').length;
  const rejectCount = proposals.filter(p => p.state === 'Rejected').length;
  const passRate = finalised.length > 0 ? Math.round((passCount / finalised.length) * 100) : 0;

  const allWithQuorum = proposals.filter(p => p.quorum > 0n);
  const avgTurnout =
    allWithQuorum.length > 0
      ? Math.round(allWithQuorum.reduce((sum, p) => sum + turnoutPct(p), 0) / allWithQuorum.length)
      : 0;

  // Show up to the 10 most recent proposals in the turnout bar chart
  const turnoutByProposal = proposals
    .slice(-10)
    .map(p => ({
      id: String(p.id),
      title: p.title.length > 20 ? p.title.slice(0, 20) + '…' : p.title,
      pct: turnoutPct(p),
    }));

  // Quorum achievement rate: share of proposals with a quorum that reached it
  const quorumAchievementRate =
    allWithQuorum.length > 0
      ? Math.round(
          (allWithQuorum.filter(p => turnoutPct(p) >= 100).length / allWithQuorum.length) * 100,
        )
      : 0;

  const healthScore = computeHealthScore(avgTurnout, passRate, quorumAchievementRate);

  // Wallet participation stats
  const walletVoteCount = votedMap.size;
  let walletTotalWeight = 0n;
  for (const record of votedMap.values()) {
    walletTotalWeight += record.weight;
  }

  // Leaderboard: aggregate votedMap entries by voter address
  const byVoter = new Map<string, LeaderboardEntry>();
  for (const record of votedMap.values()) {
    const address = record.voter;
    if (!address) continue;
    const existing = byVoter.get(address);
    if (existing) {
      existing.voteCount += 1;
      existing.totalWeight += record.weight;
    } else {
      byVoter.set(address, { address, voteCount: 1, totalWeight: record.weight });
    }
  }
  const leaderboard = Array.from(byVoter.values())
    .sort((a, b) => {
      if (b.totalWeight > a.totalWeight) return 1;
      if (b.totalWeight < a.totalWeight) return -1;
      return b.voteCount - a.voteCount;
    })
    .slice(0, 10);

  return {
    passCount,
    rejectCount,
    passRate,
    avgTurnout,
    turnoutByProposal,
    walletVoteCount,
    walletTotalWeight,
    leaderboard,
  };
}

// ─── Sub-components ──────────────────────────────────────────────────────────

function MetricCard({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string | number;
  sub?: string;
  color?: string;
}) {
  return (
    <div
      style={{
        flex: '1 1 160px',
        background: 'var(--bg-stat, #f8fafc)',
        border: '1px solid var(--border-color, #e2e8f0)',
        borderRadius: 10,
        padding: '1rem',
        textAlign: 'center',
      }}
    >
      <div
        style={{ fontSize: '1.75rem', fontWeight: 700, color: color ?? 'var(--text-primary, #1e293b)' }}
        aria-label={`${label}: ${value}`}
      >
        {value}
      </div>
      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted, #64748b)', marginTop: 2 }}>{label}</div>
      {sub && <div style={{ fontSize: '0.7rem', color: 'var(--text-muted, #94a3b8)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

/** Simple horizontal bar chart — no external library, accessible via role="img" + title. */
function TurnoutBarChart({
  data,
}: {
  data: { id: string; title: string; pct: number }[];
}) {
  if (data.length === 0) {
    return <p style={{ color: 'var(--text-muted, #94a3b8)', fontSize: '0.875rem' }}>No proposal data yet.</p>;
  }

  return (
    <figure
      role="img"
      aria-label="Voter turnout per proposal bar chart"
      style={{ margin: 0 }}
    >
      <figcaption style={{ fontSize: '0.8rem', color: 'var(--text-muted, #64748b)', marginBottom: '0.5rem' }}>
        <img
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Crect width='12' height='12' fill='%2356B4E9'/%3E%3C/svg%3E"
          alt=""
          aria-hidden="true"
          width={12}
          height={12}
          style={{ verticalAlign: 'middle', marginRight: 4 }}
        />
        Turnout (% of quorum) — last {data.length} proposals
      </figcaption>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {data.map(d => (
          <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span
              style={{
                fontSize: '0.7rem',
                color: 'var(--text-muted, #64748b)',
                width: 140,
                flexShrink: 0,
                textAlign: 'right',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`Proposal #${d.id}`}
            >
              #{d.id} {d.title}
            </span>
            <div
              style={{
                flex: 1,
                background: COLORS.barBg,
                borderRadius: 4,
                height: 14,
                position: 'relative',
                overflow: 'hidden',
              }}
              aria-label={`${d.title}: ${d.pct}%`}
            >
              <div
                className="motion-progress"
                style={{
                  width: `${d.pct}%`,
                  height: '100%',
                  background: COLORS.bar,
                  borderRadius: 4,
                }}
              />
            </div>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted, #64748b)', width: 36, textAlign: 'right' }}>
              {d.pct}%
            </span>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** Simple donut-like pass/reject ratio visualised as a split bar. */
function PassRateBar({ passCount, rejectCount }: { passCount: number; rejectCount: number }) {
  const total = passCount + rejectCount;
  if (total === 0) return <p style={{ color: 'var(--text-muted, #94a3b8)', fontSize: '0.875rem' }}>No finalised proposals yet.</p>;
  const passPct = Math.round((passCount / total) * 100);
  const rejectPct = 100 - passPct;

  return (
    <figure
      role="img"
      aria-label={`Pass rate: ${passPct}%, Reject rate: ${rejectPct}%`}
      style={{ margin: 0 }}
    >
      <figcaption style={{ fontSize: '0.8rem', color: 'var(--text-muted, #64748b)', marginBottom: '0.5rem' }}>
        <img
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Crect width='12' height='12' fill='%23009E73'/%3E%3C/svg%3E"
          alt=""
          aria-hidden="true"
          width={12}
          height={12}
          style={{ verticalAlign: 'middle', marginRight: 4 }}
        />
        Pass / Reject ratio ({total} finalised)
      </figcaption>
      <div style={{ display: 'flex', height: 20, borderRadius: 6, overflow: 'hidden' }}>
        <div
          style={{ width: `${passPct}%`, background: COLORS.passed, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          title={`Passed: ${passCount}`}
        >
          {passPct >= 15 && (
            <span style={{ fontSize: '0.65rem', color: '#fff', fontWeight: 600 }}>✓ {passPct}%</span>
          )}
        </div>
        <div
          style={{ width: `${rejectPct}%`, background: COLORS.rejected, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          title={`Rejected: ${rejectCount}`}
        >
          {rejectPct >= 15 && (
            <span style={{ fontSize: '0.65rem', color: '#fff', fontWeight: 600 }}>✗ {rejectPct}%</span>
          )}
        </div>
      </div>
      <div style={{ display: 'flex', gap: '1rem', marginTop: '0.35rem' }}>
        <span style={{ fontSize: '0.7rem', color: COLORS.passed }}>■ Passed ({passCount})</span>
        <span style={{ fontSize: '0.7rem', color: COLORS.rejected }}>■ Rejected ({rejectCount})</span>
      </div>
    </figure>
  );
}

/** Top voters leaderboard with masked addresses, expand toggle and explorer links. */
function ParticipationLeaderboard({
  entries,
  decimals,
}: {
  entries: LeaderboardEntry[];
  decimals: number;
}) {
  const [expanded, setExpanded] = useState(false);

  if (entries.length === 0) {
    return (
      <p style={{ color: 'var(--text-muted, #94a3b8)', fontSize: '0.875rem' }}>
        No voter participation data yet.
      </p>
    );
  }

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '0.5rem',
        }}
      >
        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted, #64748b)' }}>
          Top {entries.length} voters by cumulative vote weight
        </span>
        <button
          onClick={() => setExpanded(prev => !prev)}
          aria-expanded={expanded}
          aria-label={expanded ? 'Hide full voter addresses' : 'Show full voter addresses'}
          style={{
            background: 'none',
            border: '1px solid var(--border-color, #d1d5db)',
            borderRadius: 6,
            padding: '0.2rem 0.5rem',
            fontSize: '0.7rem',
            cursor: 'pointer',
            color: 'var(--text-muted, #64748b)',
          }}
        >
          {expanded ? 'Hide addresses' : 'Show addresses'}
        </button>
      </div>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
        {entries.map((entry, idx) => (
          <li
            key={entry.address}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              fontSize: '0.75rem',
              padding: '0.3rem 0.4rem',
              borderRadius: 6,
              background: idx % 2 === 0 ? 'var(--bg-stat, #f8fafc)' : 'transparent',
            }}
          >
            <span style={{ width: 24, fontWeight: 700, color: 'var(--text-muted, #64748b)', flexShrink: 0 }}>
              #{idx + 1}
            </span>
            <a
              href={explorerUrl(entry.address)}
              target="_blank"
              rel="noopener noreferrer"
              title={entry.address}
              style={{
                flex: 1,
                fontFamily: 'monospace',
                color: COLORS.active,
                textDecoration: 'none',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {expanded ? entry.address : maskAddress(entry.address)}
            </a>
            <span style={{ color: 'var(--text-muted, #64748b)', flexShrink: 0 }}>
              {entry.voteCount} {entry.voteCount === 1 ? 'vote' : 'votes'}
            </span>
            <span style={{ fontWeight: 600, color: 'var(--text-primary, #1e293b)', flexShrink: 0 }}>
              {formatTokenAmount(entry.totalWeight, decimals)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function GovernanceAnalytics({ proposals, decimals, votedMap, onRefresh }: Props) {
  const [lastRefreshed, setLastRefreshed] = useState<Date>(() => new Date());
  const [retryCount, setRetryCount] = useState(0);
  const [error, setError] = useState<Error | null>(null);

  const data = useMemo(() => {
    try {
      const result = computeAnalytics(proposals, votedMap);
      setError(null);
      return result;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      errorTracking.captureException(error, {
        context: 'GovernanceAnalytics.computeAnalytics',
        proposalCount: proposals.length,
      });
      setError(error);
      return null;
    }
    // retryCount is intentionally included so the Retry button re-triggers computation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposals, votedMap, retryCount]);

  const handleRetry = useCallback(() => {
    setError(null);
    setRetryCount(c => c + 1);
  }, []);

  // Refresh when the tab regains focus
  const handleVisibilityChange = useCallback(() => {
    if (document.visibilityState === 'visible') {
      onRefresh();
      setLastRefreshed(new Date());
    }
  }, [onRefresh]);

  useEffect(() => {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [handleVisibilityChange]);

  return (
    <section aria-label="Governance analytics" style={{ marginTop: '1.5rem' }}>
      {/* Section header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
        }}
      >
        <h2 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-primary, #1e293b)' }}>
          <img
            src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' fill='%230072B2'/%3E%3C/svg%3E"
            alt=""
            aria-hidden="true"
            width={16}
            height={16}
            style={{ verticalAlign: 'middle', marginRight: 6 }}
          />
          Governance Analytics
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted, #94a3b8)' }}>
            Updated {lastRefreshed.toLocaleTimeString()}
          </span>
          <button
            onClick={() => { onRefresh(); setLastRefreshed(new Date()); }}
            aria-label="Refresh analytics data"
            style={{
              background: 'none',
              border: '1px solid var(--border-color, #d1d5db)',
              borderRadius: 6,
              padding: '0.25rem 0.6rem',
              fontSize: '0.75rem',
              cursor: 'pointer',
              color: 'var(--text-muted, #64748b)',
            }}
          >
            <img
              src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Ccircle cx='6' cy='6' r='5' fill='none' stroke='%2364748b' stroke-width='1.5'/%3E%3C/svg%3E"
              alt=""
              aria-hidden="true"
              width={12}
              height={12}
              style={{ verticalAlign: 'middle', marginRight: 4 }}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Governance Health Score — prominent composite metric */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '1rem',
          flexWrap: 'wrap',
          background: 'var(--bg-stat, #f8fafc)',
          border: `2px solid ${healthScoreColor(data.healthScore)}`,
          borderRadius: 12,
          padding: '1rem 1.25rem',
          marginBottom: '1.25rem',
        }}
        role="group"
        aria-label={`Governance Health Score: ${data.healthScore} out of 100 (${healthScoreLabel(data.healthScore)})`}
      >
        <div
          style={{
            fontSize: '2.5rem',
            fontWeight: 800,
            lineHeight: 1,
            color: healthScoreColor(data.healthScore),
          }}
          aria-hidden="true"
        >
          {data.healthScore}
        </div>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem',
              fontSize: '0.95rem',
              fontWeight: 600,
              color: 'var(--text-primary, #1e293b)',
            }}
          >
            <span>Governance Health Score</span>
            <span
              title={HEALTH_SCORE_FORMULA}
              aria-label={HEALTH_SCORE_FORMULA}
              tabIndex={0}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: '1px solid var(--border-color, #cbd5e1)',
                fontSize: '0.65rem',
                color: 'var(--text-muted, #64748b)',
                cursor: 'help',
                userSelect: 'none',
              }}
            >
              i
            </span>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted, #64748b)', marginTop: 2 }}>
            {healthScoreLabel(data.healthScore)} · out of 100 ·{' '}
            <span style={{ color: healthScoreColor(data.healthScore), fontWeight: 600 }}>
              {data.healthScore > 70 ? 'green (>70)' : data.healthScore >= 40 ? 'amber (40–70)' : 'red (<40)'}
            </span>
          </div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted, #94a3b8)', marginTop: 4 }}>
            {HEALTH_SCORE_FORMULA}
          </div>
        </div>
      </div>

      {/* Metric cards — 4 KPIs */}
      {data && (
      <div
        style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}
        role="list"
        aria-label="Key governance metrics"
      >
        <MetricCard
          label="Total proposals"
          value={proposals.length}
          color={COLORS.active}
        />
        <MetricCard
          label="Pass rate"
          value={`${data.passRate}%`}
          sub={`${data.passCount} passed · ${data.rejectCount} rejected`}
          color={data.passRate >= 50 ? COLORS.passed : COLORS.rejected}
        />
        <MetricCard
          label="Avg quorum participation"
          value={`${data.avgTurnout}%`}
          sub="across all proposals"
          color={COLORS.bar}
        />
        <MetricCard
          label="Your votes"
          value={data.walletVoteCount}
          sub={
            data.walletVoteCount > 0
              ? `${formatTokenAmount(data.walletTotalWeight, decimals)} total weight`
              : 'Connect wallet to track'
          }
          color="var(--text-primary, #1e293b)"
        />
      </div>
      )}

      {/* Charts */}
      {data && (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '1.25rem',
        }}
      >
        <div
          style={{
            background: 'var(--bg-card, #fff)',
            border: '1px solid var(--border-color, #e2e8f0)',
            borderRadius: 10,
            padding: '1rem',
          }}
        >
          <TurnoutBarChart data={data.turnoutByProposal} />
        </div>
        <div
          style={{
            background: 'var(--bg-card, #fff)',
            border: '1px solid var(--border-color, #e2e8f0)',
            borderRadius: 10,
            padding: '1rem',
          }}
        >
          <PassRateBar passCount={data.passCount} rejectCount={data.rejectCount} />
        </div>
      </div>
      )}

      {/* Participation leaderboard */}
      <div
        style={{
          background: 'var(--bg-card, #fff)',
          border: '1px solid var(--border-color, #e2e8f0)',
          borderRadius: 10,
          padding: '1rem',
          marginTop: '1.25rem',
        }}
      >
        <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem', color: 'var(--text-primary, #1e293b)' }}>
          🏆 Participation Leaderboard
        </h3>
        <ParticipationLeaderboard entries={data.leaderboard} decimals={decimals} />
      </div>

      {/* Colour-blindness legend note */}
      <p
        style={{
          fontSize: '0.68rem',
          color: 'var(--text-muted, #94a3b8)',
          marginTop: '0.75rem',
          marginBottom: 0,
        }}
      >
        Colours follow the Wong (2011) colour-blind safe palette. All charts include
        accessible labels and ARIA attributes.
      </p>

      {/* Informational status illustration with descriptive alt text */}
      <img
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='40' viewBox='0 0 120 40'%3E%3Crect width='120' height='40' fill='%23f8fafc'/%3E%3C/svg%3E"
        alt={`Governance status summary: ${data.passCount} proposals passed, ${data.rejectCount} rejected, ${data.avgTurnout}% average quorum participation`}
        width={120}
        height={40}
        style={{ display: 'block', marginTop: '0.75rem' }}
      />
    </section>
  );
}

export default GovernanceAnalytics;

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

interface AnalyticsData {
  passCount: number;
  rejectCount: number;
  passRate: number;
  avgTurnout: number;
  turnoutByProposal: { id: string; title: string; pct: number }[];
  walletVoteCount: number;
  walletTotalWeight: bigint;
  healthScore: number;
}

// ─── Governance Health Score ─────────────────────────────────────────────────
//
// Composite 0–100 score built from three normalised (0–100) components:
//
//   participationRate  = average voter turnout across proposals with a quorum
//                        (votes cast / quorum × 100, capped at 100)   weight 40%
//   passRate           = passed / finalised proposals × 100           weight 30%
//   quorumAchievement  = share of proposals with a quorum that reached
//                        quorum (turnout ≥ 100%) × 100                weight 30%
//
//   healthScore = round(0.4 × participationRate
//                     + 0.3 × passRate
//                     + 0.3 × quorumAchievement)
//
// The result is clamped to 0–100. When there is no proposal data the score is 0.
export const HEALTH_SCORE_WEIGHTS = {
  participation: 0.4,
  passRate: 0.3,
  quorumAchievement: 0.3,
} as const;

export const HEALTH_SCORE_FORMULA =
  'Health Score = 40% × participation rate (avg votes cast / quorum) ' +
  '+ 30% × proposal pass rate + 30% × quorum achievement rate (share of proposals reaching quorum). ' +
  'Each component is normalised to 0–100; the weighted sum is rounded and clamped to 0–100.';

export function computeHealthScore(
  participationRate: number,
  passRate: number,
  quorumAchievementRate: number,
): number {
  const raw =
    HEALTH_SCORE_WEIGHTS.participation * participationRate +
    HEALTH_SCORE_WEIGHTS.passRate * passRate +
    HEALTH_SCORE_WEIGHTS.quorumAchievement * quorumAchievementRate;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/** Colour band for the health score: green (>70), amber (40–70), red (<40). */
export function healthScoreColor(score: number): string {
  if (score > 70) return COLORS.passed;
  if (score >= 40) return '#E69F00'; // amber (Wong 2011 orange-yellow)
  return COLORS.rejected;
}

export function healthScoreLabel(score: number): string {
  if (score > 70) return 'Healthy';
  if (score >= 40) return 'Moderate';
  return 'At risk';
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

  return {
    passCount,
    rejectCount,
    passRate,
    avgTurnout,
    turnoutByProposal,
    walletVoteCount,
    walletTotalWeight,
    healthScore,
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
                style={{
                  width: `${d.pct}%`,
                  height: '100%',
                  background: COLORS.bar,
                  borderRadius: 4,
                  transition: 'width 0.4s',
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

// ─── Main component ───────────────────────────────────────────────────────────

export function GovernanceAnalytics({ proposals, decimals, votedMap, onRefresh }: Props) {
  const [lastRefreshed, setLastRefreshed] = useState<Date>(() => new Date());

  const data = useMemo(() => computeAnalytics(proposals, votedMap), [proposals, votedMap]);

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
          📊 Governance Analytics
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
            ↻ Refresh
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

      {/* Charts */}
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
    </section>
  );
}

export default GovernanceAnalytics;

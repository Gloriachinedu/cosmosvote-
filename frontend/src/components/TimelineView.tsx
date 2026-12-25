import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';

export type ProposalState =
  | 'Active'
  | 'Passed'
  | 'Rejected'
  | 'Executed'
  | 'Cancelled';

export interface TimelineProposal {
  id: string | number;
  title: string;
  state: ProposalState;
  start_time: string;
  end_time: string;
}

interface TimelineViewProps {
  proposals: TimelineProposal[];
  onSelect?: (proposal: TimelineProposal) => void;
  className?: string;
}

const STATE_COLORS: Record<ProposalState, { bg: string; border: string; text: string }> = {
  Active: { bg: '#2563eb', border: '#1d4ed8', text: '#ffffff' },
  Passed: { bg: '#16a34a', border: '#15803d', text: '#ffffff' },
  Rejected: { bg: '#dc2626', border: '#b91c1c', text: '#ffffff' },
  Executed: { bg: '#7c3aed', border: '#6d28d9', text: '#ffffff' },
  Cancelled: { bg: '#6b7280', border: '#4b5563', text: '#ffffff' },
};

const STATE_LABELS: Record<ProposalState, string> = {
  Active: 'Active',
  Passed: 'Passed',
  Rejected: 'Rejected',
  Executed: 'Executed',
  Cancelled: 'Cancelled',
};

function parseTime(value: string): number {
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

function formatDate(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatDateTime(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function generateTicks(min: number, max: number, count: number): number[] {
  if (max <= min) return [min];
  const ticks: number[] = [];
  const step = (max - min) / (count - 1);
  for (let i = 0; i < count; i++) {
    ticks.push(min + step * i);
  }
  return ticks;
}

const TimelineView: React.FC<TimelineViewProps> = ({
  proposals,
  onSelect,
  className,
}) => {
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const barRefs = useRef<Array<HTMLDivElement | null>>([]);

  const normalized = useMemo(() => {
    return proposals
      .map((p) => {
        const start = parseTime(p.start_time);
        const end = parseTime(p.end_time);
        return {
          proposal: p,
          start,
          end: end < start ? start : end,
        };
      })
      .sort((a, b) => a.start - b.start || a.end - b.end);
  }, [proposals]);

  const { minTime, maxTime } = useMemo(() => {
    if (normalized.length === 0) {
      const now = Date.now();
      return { minTime: now, maxTime: now };
    }
    let min = Infinity;
    let max = -Infinity;
    for (const item of normalized) {
      if (item.start < min) min = item.start;
      if (item.end > max) max = item.end;
    }
    if (max <= min) {
      max = min + 24 * 60 * 60 * 1000;
    }
    return { minTime: min, maxTime: max };
  }, [normalized]);

  const ticks = useMemo(() => generateTicks(minTime, maxTime, 6), [minTime, maxTime]);

  const span = maxTime - minTime || 1;

  const toPercent = useCallback(
    (ts: number) => {
      const pct = ((ts - minTime) / span) * 100;
      return Math.max(0, Math.min(100, pct));
    },
    [minTime, span]
  );

  const focusBar = useCallback((index: number) => {
    const el = barRefs.current[index];
    if (el) {
      el.focus();
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, index: number, proposal: TimelineProposal) => {
      const total = normalized.length;
      if (total === 0) return;

      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight': {
          e.preventDefault();
          const next = (index + 1) % total;
          setFocusedIndex(next);
          focusBar(next);
          break;
        }
        case 'ArrowUp':
        case 'ArrowLeft': {
          e.preventDefault();
          const prev = (index - 1 + total) % total;
          setFocusedIndex(prev);
          focusBar(prev);
          break;
        }
        case 'Home': {
          e.preventDefault();
          setFocusedIndex(0);
          focusBar(0);
          break;
        }
        case 'End': {
          e.preventDefault();
          setFocusedIndex(total - 1);
          focusBar(total - 1);
          break;
        }
        case 'Enter':
        case ' ': {
          e.preventDefault();
          onSelect?.(proposal);
          break;
        }
        default:
          break;
      }
    },
    [normalized.length, focusBar, onSelect]
  );

  useEffect(() => {
    if (focusedIndex >= normalized.length) {
      setFocusedIndex(-1);
    }
  }, [normalized.length, focusedIndex]);

  if (normalized.length === 0) {
    return (
      <div
        className={className}
        role="region"
        aria-label="Governance timeline"
        style={{
          padding: '24px',
          textAlign: 'center',
          color: '#6b7280',
          border: '1px dashed #d1d5db',
          borderRadius: '8px',
        }}
      >
        No proposals to display on the timeline.
      </div>
    );
  }

  return (
    <div
      className={className}
      role="region"
      aria-label="Governance timeline"
      style={{
        width: '100%',
        fontFamily: 'inherit',
        fontSize: '14px',
      }}
    >
      {/* Time axis header */}
      <div
        role="presentation"
        style={{
          position: 'relative',
          height: '32px',
          marginLeft: '240px',
          marginRight: '16px',
          borderBottom: '1px solid #d1d5db',
        }}
      >
        {ticks.map((tick, i) => {
          const left = toPercent(tick);
          return (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: `${left}%`,
                top: 0,
                bottom: 0,
                transform: 'translateX(-50%)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'flex-end',
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  fontSize: '11px',
                  color: '#6b7280',
                  whiteSpace: 'nowrap',
                  paddingBottom: '4px',
                }}
              >
                {formatDate(tick)}
              </span>
              <span
                style={{
                  width: '1px',
                  height: '6px',
                  backgroundColor: '#9ca3af',
                }}
              />
            </div>
          );
        })}
      </div>

      {/* Rows */}
      <div role="list" aria-label="Proposals timeline">
        {normalized.map((item, index) => {
          const { proposal, start, end } = item;
          const left = toPercent(start);
          const right = toPercent(end);
          const width = Math.max(right - left, 0.5);
          const colors = STATE_COLORS[proposal.state] ?? STATE_COLORS.Cancelled;
          const isFocused = focusedIndex === index;
          const ariaLabel = `${proposal.title} — ${STATE_LABELS[proposal.state]}, from ${formatDateTime(
            start
          )} to ${formatDateTime(end)}`;

          return (
            <div
              key={proposal.id}
              role="listitem"
              style={{
                display: 'flex',
                alignItems: 'center',
                height: '44px',
                borderBottom: '1px solid #f3f4f6',
              }}
            >
              {/* Title column */}
              <div
                style={{
                  width: '240px',
                  flexShrink: 0,
                  paddingRight: '12px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: '#111827',
                }}
                title={proposal.title}
              >
                {proposal.title}
              </div>

              {/* Track */}
              <div
                style={{
                  position: 'relative',
                  flex: 1,
                  height: '100%',
                  marginRight: '16px',
                }}
              >
                {/* Grid lines */}
                {ticks.map((tick, i) => (
                  <div
                    key={i}
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: `${toPercent(tick)}%`,
                      top: 0,
                      bottom: 0,
                      width: '1px',
                      backgroundColor: '#f3f4f6',
                      pointerEvents: 'none',
                    }}
                  />
                ))}

                {/* Bar */}
                <div
                  ref={(el) => {
                    barRefs.current[index] = el;
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={ariaLabel}
                  aria-pressed={isFocused}
                  title={ariaLabel}
                  onClick={() => onSelect?.(proposal)}
                  onFocus={() => setFocusedIndex(index)}
                  onBlur={() => {
                    setFocusedIndex((prev) => (prev === index ? -1 : prev));
                  }}
                  onKeyDown={(e) => handleKeyDown(e, index, proposal)}
                  style={{
                    position: 'absolute',
                    left: `${left}%`,
                    width: `${width}%`,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    height: '24px',
                    backgroundColor: colors.bg,
                    border: `1px solid ${colors.border}`,
                    borderRadius: '4px',
                    color: colors.text,
                    fontSize: '12px',
                    lineHeight: '22px',
                    padding: '0 6px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    boxSizing: 'border-box',
                    outline: isFocused ? `2px solid #111827` : 'none',
                    outlineOffset: '2px',
                    transition: 'outline 0.1s ease',
                  }}
                >
                  {STATE_LABELS[proposal.state]}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div
        role="list"
        aria-label="State legend"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          marginTop: '16px',
          marginLeft: '240px',
        }}
      >
        {(Object.keys(STATE_COLORS) as ProposalState[]).map((state) => (
          <div
            key={state}
            role="listitem"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              color: '#374151',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '12px',
                height: '12px',
                borderRadius: '2px',
                backgroundColor: STATE_COLORS[state].bg,
                border: `1px solid ${STATE_COLORS[state].border}`,
              }}
            />
            {STATE_LABELS[state]}
          </div>
        ))}
      </div>
    </div>
  );
};

export default TimelineView;
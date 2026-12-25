/**
 * Type definitions for the keeper service
 */

export interface KeeperConfig {
  network: string;
  rpcUrl: string;
  governanceContractId: string;
  keeperSecretKey: string;
  pollIntervalMinutes: number;
  logLevel: string;
  alerts: AlertConfig;
  /**
   * Multiplier applied to the poll interval while the governance contract is
   * paused. Optional for backwards compatibility; defaults to
   * DEFAULT_PAUSE_BACKOFF_MULTIPLIER when absent.
   */
  pauseBackoffMultiplier?: number;
  /**
   * Upper bound (in minutes) for the backed-off poll interval while the
   * governance contract is paused. Optional for backwards compatibility;
   * defaults to DEFAULT_MAX_PAUSE_BACKOFF_MINUTES when absent.
   */
  maxPauseBackoffMinutes?: number;
}

export interface AlertConfig {
  slackWebhookUrl?: string;
  discordWebhookUrl?: string;
  email?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
}

export interface Proposal {
  id: bigint;
  proposer: string;
  title: string;
  description: string;
  votes_yes: bigint;
  votes_no: bigint;
  votes_abstain: bigint;
  quorum: bigint;
  start_time: bigint;
  end_time: bigint;
  state: ProposalState;
}

export type ProposalState = 'Active' | 'Passed' | 'Rejected' | 'Executed' | 'Cancelled';

export interface FinalizationResult {
  proposalId: bigint;
  success: boolean;
  error?: string;
  txHash?: string;
}

export interface FinalizationReport {
  timestamp: Date;
  totalChecked: number;
  totalFinalized: number;
  successes: FinalizationResult[];
  failures: FinalizationResult[];
}

/**
 * Tracks whether the keeper is currently backed off because the governance
 * contract is paused.
 */
export interface KeeperPauseState {
  /** Whether the contract is currently paused and the keeper is backed off. */
  paused: boolean;
  /** When the pause was first detected, if currently paused. */
  pausedSince?: Date;
  /** The current effective poll interval in minutes (backed off while paused). */
  effectivePollIntervalMinutes: number;
  /** Number of consecutive poll cycles skipped/backed off due to the pause. */
  backoffCycles: number;
  /** Timestamp of the next scheduled poll attempt. */
  nextPollAt?: Date;
}

export const DEFAULT_PAUSE_BACKOFF_MULTIPLIER = 2;
export const DEFAULT_MAX_PAUSE_BACKOFF_MINUTES = 60;

/**
 * Returns a KeeperConfig with pause-backoff defaults applied for any absent
 * fields, preserving all other values.
 */
export function withPauseBackoffDefaults(config: KeeperConfig): KeeperConfig & {
  pauseBackoffMultiplier: number;
  maxPauseBackoffMinutes: number;
} {
  const multiplier =
    config.pauseBackoffMultiplier !== undefined && config.pauseBackoffMultiplier > 0
      ? config.pauseBackoffMultiplier
      : DEFAULT_PAUSE_BACKOFF_MULTIPLIER;
  const maxBackoff =
    config.maxPauseBackoffMinutes !== undefined && config.maxPauseBackoffMinutes > 0
      ? config.maxPauseBackoffMinutes
      : DEFAULT_MAX_PAUSE_BACKOFF_MINUTES;

  return {
    ...config,
    pauseBackoffMultiplier: multiplier,
    maxPauseBackoffMinutes: Math.max(maxBackoff, config.pollIntervalMinutes),
  };
}

/**
 * Creates an initial (not paused) KeeperPauseState for the given config.
 */
export function createInitialPauseState(config: KeeperConfig): KeeperPauseState {
  return {
    paused: false,
    effectivePollIntervalMinutes: config.pollIntervalMinutes,
    backoffCycles: 0,
  };
}
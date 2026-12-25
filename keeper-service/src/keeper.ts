/**
 * Keeper service - automatically finalizes expired proposals
 */
import {
  Contract,
  Keypair,
  Networks,
  SorobanRpc,
  TransactionBuilder,
  Operation,
  BASE_FEE,
  scValToNative,
} from '@stellar/stellar-sdk';
import { KeeperConfig, Proposal, FinalizationResult, FinalizationReport } from './types';
import { AlertService } from './alerts';

/**
 * Error code returned by the governance contract when it is paused.
 */
export const CONTRACT_PAUSED_ERROR_CODE = 'ContractPaused';

/**
 * Matches the ContractPaused error in simulation errors, transaction
 * result strings, or thrown error messages.
 */
export function isContractPausedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes(CONTRACT_PAUSED_ERROR_CODE);
}

export interface KeeperBackoffState {
  /** Whether the keeper is currently backing off due to a contract pause */
  paused: boolean;
  /** Current polling interval in milliseconds */
  currentIntervalMs: number;
  /** Number of consecutive pause detections */
  consecutivePauseDetections: number;
}

export class KeeperService {
  private server: SorobanRpc.Server;
  private sourceKeypair: Keypair;
  private contract: Contract;
  private alertService: AlertService;

  constructor(private config: KeeperConfig, server?: SorobanRpc.Server) {
    this.server = server ?? new SorobanRpc.Server(config.rpcUrl);
    this.sourceKeypair = Keypair.fromSecret(config.keeperSecretKey);
    this.contract = new Contract(config.governanceContractId);
    this.alertService = new AlertService(config.alerts);
    this.currentIntervalMs = this.getBaseIntervalMs();
  }

  /**
   * Main polling loop - checks for expired proposals and finalizes them.
   * Uses a self-scheduling timer so the interval can change dynamically
   * (e.g. when backing off due to a contract pause).
   */
  async run(): Promise<void> {
    console.log(`Keeper service started on ${this.config.network}`);
    console.log(`Polling every ${this.config.pollIntervalMinutes} minutes`);
    console.log(`Governance contract: ${this.config.governanceContractId}`);

    this.stopped = false;

    // Run immediately on start
    await this.pollAndFinalize();

    // Schedule subsequent polls
    this.scheduleNextPoll();
  }

  /**
   * Stop the polling loop (useful for tests and graceful shutdown).
   */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Expose the current backoff state for observability and tests.
   */
  getBackoffState(): KeeperBackoffState {
    return {
      paused: this.paused,
      currentIntervalMs: this.currentIntervalMs,
      consecutivePauseDetections: this.consecutivePauseDetections,
    };
  }

  /**
   * Run a single poll cycle. Exposed for tests that want to drive polling
   * deterministically without waiting on timers.
   */
  async pollOnce(): Promise<void> {
    await this.pollAndFinalize();
  }

  private scheduleNextPoll(): void {
    if (this.stopped) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.stopped) {
        return;
      }
      await this.pollAndFinalize();
      this.scheduleNextPoll();
    }, this.currentIntervalMs);
  }

  private getBaseIntervalMs(): number {
    return this.config.pollIntervalMinutes * 60 * 1000;
  }

  private getMaxPauseBackoffMs(): number {
    const maxMinutes =
      this.config.maxPauseBackoffMinutes ??
      Math.max(this.config.pollIntervalMinutes * 16, this.config.pollIntervalMinutes);
    return maxMinutes * 60 * 1000;
  }

  private getPauseBackoffMultiplier(): number {
    return this.config.pauseBackoffMultiplier ?? 2;
  }

  /**
   * Enter (or deepen) the pause backoff state.
   */
  private enterPauseBackoff(): void {
    this.paused = true;
    this.consecutivePauseDetections += 1;

    const multiplier = this.getPauseBackoffMultiplier();
    const maxMs = this.getMaxPauseBackoffMs();
    const baseMs = this.getBaseIntervalMs();

    // Exponential backoff: base * multiplier^n, capped at max
    const exponent = Math.max(this.consecutivePauseDetections - 1, 0);
    const nextMs = Math.min(baseMs * Math.pow(multiplier, exponent), maxMs);

    this.currentIntervalMs = nextMs;
  }

  /**
   * Reset backoff state after a successful finalise (contract unpaused).
   */
  private resetPauseBackoff(): void {
    if (this.paused) {
      console.log('Keeper: governance contract no longer paused, resuming normal polling');
    }
    this.paused = false;
    this.consecutivePauseDetections = 0;
    this.currentIntervalMs = this.getBaseIntervalMs();
  }

  /**
   * Poll for expired proposals and finalize them.
   * Exposed publicly so it can be driven directly (e.g. from smoke tests).
   */
  async pollAndFinalize(): Promise<void> {
    const timestamp = new Date();
    console.log(`[${timestamp.toISOString()}] Checking for expired proposals...`);

    try {
      if (!(await this.pingContract())) {
        console.warn('Governance contract is paused; skipping this poll');
        return;
      }

      const expiredProposals = await this.getExpiredProposals();
      console.log(`Found ${expiredProposals.length} expired proposal(s)`);

      if (expiredProposals.length === 0) {
        return;
      }

      const results: FinalizationResult[] = [];
      let pauseDetected = false;

      for (const proposal of expiredProposals) {
        const result = await this.finalizeProposal(proposal.id);
        results.push(result);

        if (result.success) {
          console.log(`✅ Finalized proposal #${proposal.id} (tx: ${result.txHash})`);
          // A successful finalise means the contract is no longer paused
          this.resetPauseBackoff();
        } else if (result.contractPaused) {
          // Contract is paused: log at INFO level and back off
          console.info(
            `Keeper: finalise for proposal #${proposal.id} blocked - contract is paused (${CONTRACT_PAUSED_ERROR_CODE})`,
          );
          pauseDetected = true;
          this.enterPauseBackoff();
          break;
        } else {
          console.error(`❌ Failed to finalize proposal #${proposal.id}: ${result.error}`);
        }

        // Add delay between transactions to avoid rate limiting
        await this.sleep(2000);
      }

      if (pauseDetected) {
        console.info(
          `Keeper: backing off polling to ${Math.round(this.currentIntervalMs / 60000)} minute(s) while contract is paused`,
        );
        // Do not send failure alerts for pause-related blocks
        return;
      }

      const report: FinalizationReport = {
        timestamp,
        totalChecked: expiredProposals.length,
        totalFinalized: results.filter(r => r.success).length,
        successes: results.filter(r => r.success),
        failures: results.filter(r => !r.success),
      };

      // Send alerts if there are failures
      await this.alertService.sendAlert(report);

    } catch (error) {
      if (isContractPausedError(error)) {
        console.info(
          `Keeper: polling blocked - contract is paused (${CONTRACT_PAUSED_ERROR_CODE})`,
        );
        this.enterPauseBackoff();
        return;
      }
      console.error('Error in polling loop:', error);
    }
  }

  /**
   * Liveness check: true if the contract is accepting calls, false if paused.
   * Throws if the contract is uninitialized or unreachable.
   */
  private async pingContract(): Promise<boolean> {
    const account = await this.server.getAccount(this.sourceKeypair.publicKey());
    const transaction = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.getNetworkPassphrase(),
    })
      .addOperation(this.contract.call('ping'))
      .setTimeout(30)
      .build();

    const simulated = await this.server.simulateTransaction(transaction);
    if (SorobanRpc.Api.isSimulationError(simulated)) {
      throw new Error(`Governance contract health check failed: ${simulated.error}`);
    }
    if (!simulated.result) {
      throw new Error('Governance contract health check returned no result');
    }
    return scValToNative(simulated.result.retval) === true;
  }

  /**
   * Get all expired Active proposals
   */
  async getExpiredProposals(): Promise<Proposal[]> {
    try {
      // Get proposal count
      const countResult = await this.server.getContractData(
        this.config.governanceContractId,
        this.contract.getFootprint(),
      );

      // In a real implementation, we'd need to query the contract for active proposals
      // and filter by end_time < now. For now, this is a placeholder that demonstrates
      // the structure. The actual implementation would use contract view functions.

      // This is a simplified version - in production you'd query a list of active proposals
      // and check their end_time against current ledger timestamp
      
      const proposals: Proposal[] = [];
      const now = Math.floor(Date.now() / 1000);

      // Placeholder: In reality, fetch from contract via view function or RPC
      // For demonstration purposes, this would iterate through known proposal IDs
      
      return proposals;
    } catch (error) {
      if (isContractPausedError(error)) {
        throw error;
      }
      console.error('Error fetching proposals:', error);
      return [];
    }
  }

  /**
   * Finalize a single proposal
   */
  async finalizeProposal(proposalId: bigint): Promise<FinalizationResult> {
    try {
      // Get account
      const account = await this.server.getAccount(this.sourceKeypair.publicKey());

      // Build finalize transaction
      const transaction = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call('finalise', ...[proposalId])
        )
        .setTimeout(30)
        .build();

      // Simulate first
      const simulated = await this.server.simulateTransaction(transaction);
      
      if (SorobanRpc.Api.isSimulationError(simulated)) {
        if (isContractPausedError(simulated.error)) {
          return {
            proposalId,
            success: false,
            error: simulated.error,
            contractPaused: true,
          };
        }
        throw new Error(`Simulation failed: ${simulated.error}`);
      }

      // Prepare and sign transaction
      const prepared = SorobanRpc.assembleTransaction(transaction, simulated).build();
      prepared.sign(this.sourceKeypair);

      // Submit transaction
      const response = await this.server.sendTransaction(prepared);

      if (response.status === 'PENDING') {
        // Wait for confirmation
        let getResponse = await this.server.getTransaction(response.hash);
        while (getResponse.status === SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
          await this.sleep(1000);
          getResponse = await this.server.getTransaction(response.hash);
        }

        if (getResponse.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
          return {
            proposalId,
            success: true,
            txHash: response.hash,
          };
        } else {
          const failureDetail = `Transaction failed with status: ${getResponse.status}`;
          if (isContractPausedError(failureDetail)) {
            return {
              proposalId,
              success: false,
              error: failureDetail,
              contractPaused: true,
            };
          }
          return {
            proposalId,
            success: false,
            error: failureDetail,
          };
        }
      } else {
        const failureDetail = `Transaction submission failed: ${response.status}`;
        if (isContractPausedError(failureDetail)) {
          return {
            proposalId,
            success: false,
            error: failureDetail,
            contractPaused: true,
          };
        }
        return {
          proposalId,
          success: false,
          error: failureDetail,
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isContractPausedError(error)) {
        return {
          proposalId,
          success: false,
          error: message,
          contractPaused: true,
        };
      }
      return {
        proposalId,
        success: false,
        error: message,
      };
    }
  }

  private getNetworkPassphrase(): string {
    switch (this.config.network.toLowerCase()) {
      case 'mainnet':
        return Networks.PUBLIC;
      case 'testnet':
        return Networks.TESTNET;
      default:
        return Networks.TESTNET;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
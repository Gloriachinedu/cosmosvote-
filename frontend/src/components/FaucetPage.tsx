import { useCallback, useEffect, useState } from 'react';
import { ACTIVE_NETWORK, config } from '../config';
import { useWalletStore } from '../store/walletStore';
import styles from './FaucetPage.module.css';

interface FaucetClaim {
  amount: string;
  symbol: string;
  transactionHash: string;
  explorerUrl: string;
}

interface FaucetHistoryEntry {
  amount: string;
  symbol: string;
  transactionHash: string;
  explorerUrl?: string;
  timestamp: string;
}

const FAUCET_API_URL = (import.meta.env.VITE_FAUCET_API_URL as string | undefined)?.replace(/\/$/, '');

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return date.toLocaleString();
}

export function FaucetPage() {
  const { walletAddress, connect, refreshBalance } = useWalletStore();
  const [claim, setClaim] = useState<FaucetClaim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [history, setHistory] = useState<FaucetHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const fetchFaucetHistory = useCallback(async (address: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await fetch(`${FAUCET_API_URL || ''}/api/faucet/history/${encodeURIComponent(address)}`);
      const result = await response.json() as FaucetHistoryEntry[] | { claims?: FaucetHistoryEntry[]; error?: string };
      if (!response.ok) {
        throw new Error('error' in result && result.error ? result.error : 'Failed to load claim history.');
      }
      const entries = Array.isArray(result) ? result : (result.claims ?? []);
      setHistory(entries);
    } catch (historyFetchError) {
      setHistory([]);
      setHistoryError(historyFetchError instanceof Error ? historyFetchError.message : 'Failed to load claim history.');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!walletAddress || ACTIVE_NETWORK !== 'testnet') {
      setHistory([]);
      setHistoryError(null);
      setHistoryLoading(false);
      return;
    }
    void fetchFaucetHistory(walletAddress);
  }, [walletAddress, fetchFaucetHistory]);

  async function connectWallet(wallet: 'Freighter' | 'xBull') {
    setConnecting(true);
    setError(null);
    try {
      await connect(wallet);
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'Wallet connection failed.');
    } finally {
      setConnecting(false);
    }
  }

  async function requestTokens() {
    if (!walletAddress || claiming) return;
    setClaiming(true);
    setError(null);
    setClaim(null);
    try {
      const response = await fetch(`${FAUCET_API_URL || ''}/api/faucet/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: walletAddress }),
      });
      const result = await response.json() as FaucetClaim | { error?: string };
      if (!response.ok) throw new Error('error' in result && result.error ? result.error : 'Faucet request failed.');
      setClaim(result as FaucetClaim);
      await refreshBalance();
      await fetchFaucetHistory(walletAddress);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Faucet request failed.');
    } finally {
      setClaiming(false);
    }
  }

  const isTestnet = ACTIVE_NETWORK === 'testnet';
  const tokenUrl = `https://stellar.expert/explorer/testnet/contract/${config.tokenContractId}`;
  // Audit: this component renders no <img> elements (brand mark is text, no icons or
  // illustrations are used), so there are no image alt attributes to set here.

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">CosmosVote <span>TESTNET</span></a>
        <a className={styles.backLink} href="/">Back to governance</a>
      </header>
      <main className={styles.main}>
        <p className={styles.eyebrow}>Testnet access</p>
        <h1>Get VOTE tokens</h1>
        <p className={styles.description}>
          Request a small test allocation for trying proposals and voting. Claims are limited to one per wallet every 24 hours.
        </p>

        {!isTestnet ? (
          <p className={styles.notice} role="status">The token faucet is available on Stellar testnet only.</p>
        ) : !walletAddress ? (
          <div className={styles.connectSection}>
            <div className={styles.connectButtons}>
              <button className={styles.primaryButton} onClick={() => connectWallet('Freighter')} disabled={connecting}>
                {connecting ? 'Connecting…' : 'Connect Freighter'}
              </button>
              <button className={styles.secondaryButton} onClick={() => connectWallet('xBull')} disabled={connecting}>
                Connect xBull
              </button>
            </div>
            {error && <p className={styles.error} role="alert">{error}</p>}
          </div>
        ) : (
          <section className={styles.claimSection} aria-labelledby="claim-title">
            <div className={styles.walletRow}>
              <span id="claim-title">Connected wallet</span>
              <code>{walletAddress.slice(0, 6)}…{walletAddress.slice(-6)}</code>
            </div>
            <button className={styles.primaryButton} onClick={requestTokens} disabled={claiming}>
              {claiming ? 'Requesting tokens…' : 'Get Test Tokens'}
            </button>
            {error && <p className={styles.error} role="alert">{error}</p>}
            {claim && (
              <div className={styles.success} role="status">
                <strong>{claim.amount} {claim.symbol} sent</strong>
                <div className={styles.receiptLinks}>
                  <a href={tokenUrl} target="_blank" rel="noreferrer">View VOTE token</a>
                  <a href={claim.explorerUrl} target="_blank" rel="noreferrer">View transaction</a>
                </div>
                <code className={styles.hash}>{claim.transactionHash}</code>
              </div>
            )}
            <div className={styles.historySection} aria-labelledby="history-title">
              <h2 id="history-title">Claim history</h2>
              {historyLoading ? (
                <p className={styles.notice} role="status">Loading claim history…</p>
              ) : historyError ? (
                <p className={styles.error} role="alert">{historyError}</p>
              ) : history.length === 0 ? (
                <p className={styles.notice} role="status">This wallet has not claimed any test tokens yet.</p>
              ) : (
                <ul className={styles.historyList}>
                  {history.map((entry) => {
                    const explorerUrl = entry.explorerUrl
                      ?? `https://stellar.expert/explorer/testnet/tx/${entry.transactionHash}`;
                    return (
                      <li key={`${entry.transactionHash}-${entry.timestamp}`} className={styles.historyItem}>
                        <strong>{entry.amount} {entry.symbol}</strong>
                        <time dateTime={entry.timestamp}>{formatTimestamp(entry.timestamp)}</time>
                        <a href={explorerUrl} target="_blank" rel="noreferrer">
                          <code className={styles.hash}>{entry.transactionHash}</code>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
import { StrKey } from '@stellar/stellar-sdk';

export function maskAddress(addr: string): string {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

/**
 * Validates a Stellar Ed25519 public key (`G...`) using full StrKey
 * validation, including length, prefix, and checksum verification.
 *
 * @param value The raw string to validate.
 * @returns Whether the value is a valid Stellar address.
 */
export function isValidStellarAddress(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }

  try {
    return StrKey.isValidEd25519PublicKey(trimmed);
  } catch {
    return false;
  }
}

/**
 * Default token symbol used when formatting token amounts.
 */
export const DEFAULT_TOKEN_SYMBOL = 'CVT';

/**
 * Formats a raw integer token amount into a human-readable string with the
 * token symbol appended (e.g. `1.00 CVT`).
 *
 * @param amount The raw amount in the token's smallest unit.
 * @param decimals The number of decimals the token uses.
 * @param symbol Optional token symbol; defaults to `DEFAULT_TOKEN_SYMBOL`.
 * @returns A human-readable amount string, e.g. `1.00 CVT`.
 */
export function formatTokenAmount(
  amount: bigint,
  decimals: number,
  symbol: string = DEFAULT_TOKEN_SYMBOL,
): string {
  const negative = amount < 0n;
  const str = String(negative ? -amount : amount);

  let formatted: string;
  if (decimals <= 0) {
    formatted = str.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  } else {
    const padded = str.padStart(decimals + 1, '0');
    const intPart = padded
      .slice(0, -decimals)
      .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const fracPart = padded.slice(-decimals).slice(0, 2).padEnd(2, '0');
    formatted = `${intPart}.${fracPart}`;
  }

  const sign = negative && formatted !== '0.00' && formatted !== '0' ? '-' : '';
  return `${sign}${formatted} ${symbol}`;
}

/**
 * Returns true only when `value` parses as a URL whose protocol is exactly
 * `https:`. Used to validate optional link fields (e.g. proposal discussion
 * URLs) before submission.
 *
 * @param value The raw string to validate.
 * @returns Whether the value is a valid HTTPS URL.
 */
export function isValidHttpsUrl(value: string): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return false;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Maximum length (in characters) of a sanitized wallet-facing message.
 */
export const WALLET_MESSAGE_MAX_LENGTH = 200;

/**
 * Placeholder inserted in place of stripped non-ASCII characters.
 */
export const WALLET_MESSAGE_PLACEHOLDER = '?';

/**
 * Sanitizes a wallet-facing transaction memo/message so it is safe to display
 * in a wallet UI.
 *
 * Rules:
 * - Null bytes (`\u0000`) are removed.
 * - C0 control characters (`\u0000`-`\u001F`) and DEL (`\u007F`) are removed,
 *   except for common whitespace (`\t`, `\n`, `\r`) which are normalized below.
 * - C1 control characters (`\u0080`-`\u009F`) are removed.
 * - All non-ASCII characters (including Unicode, emoji, etc.) are replaced
 *   with `WALLET_MESSAGE_PLACEHOLDER`.
 * - Runs of whitespace are collapsed into a single space and the result is
 *   trimmed.
 * - The result is truncated to `WALLET_MESSAGE_MAX_LENGTH` characters.
 *
 * @param input The raw message string.
 * @returns An ASCII-safe, whitespace-normalized, length-bounded string.
 */
export function sanitizeWalletMessage(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return '';
  }

  let result = '';

  for (const ch of input) {
    const code = ch.codePointAt(0)!;

    // Null byte: drop.
    if (code === 0x00) {
      continue;
    }

    // C0 control characters (including \t, \n, \r) -> treat as whitespace.
    if (code <= 0x1f) {
      result += ' ';
      continue;
    }

    // DEL and C1 control characters: drop.
    if (code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }

    // Non-ASCII (including emoji and other Unicode): replace with placeholder.
    if (code > 0x7e) {
      result += WALLET_MESSAGE_PLACEHOLDER;
      continue;
    }

    // Printable ASCII: keep.
    result += ch;
  }

  // Normalize whitespace: collapse runs and trim.
  result = result.replace(/\s+/g, ' ').trim();

  // Enforce max length.
  if (result.length > WALLET_MESSAGE_MAX_LENGTH) {
    result = result.slice(0, WALLET_MESSAGE_MAX_LENGTH).trim();
  }

  return result;
}

/**
 * A single vote history row used for CSV export.
 */
export interface VoteCsvRow {
  proposalId: bigint | string;
  proposalTitle: string;
  vote: string;
  weight: bigint;
  timestamp: number | string;
}

/**
 * Escapes a single CSV field per RFC 4180: fields containing commas, quotes,
 * or newlines are wrapped in double quotes with internal quotes doubled.
 */
function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serializes vote history rows into a CSV string with the header row
 * `proposal_id,proposal_title,vote,weight,timestamp`.
 *
 * @param rows The vote history rows to serialize.
 * @returns The CSV content as a string.
 */
export function votesToCsv(rows: VoteCsvRow[]): string {
  const header = 'proposal_id,proposal_title,vote,weight,timestamp';
  const lines = rows.map((row) =>
    [
      escapeCsvField(String(row.proposalId)),
      escapeCsvField(String(row.proposalTitle ?? '')),
      escapeCsvField(String(row.vote ?? '')),
      escapeCsvField(String(row.weight)),
      escapeCsvField(String(row.timestamp)),
    ].join(','),
  );
  return [header, ...lines].join('\r\n');
}

/**
 * Triggers a client-side download of the given vote history rows as a CSV file.
 * The filename includes the wallet address and the current date
 * (`votes-<walletAddress>-<YYYY-MM-DD>.csv`).
 *
 * @param walletAddress The connected wallet address.
 * @param rows The vote history rows to export.
 */
export function downloadVotesCsv(walletAddress: string, rows: VoteCsvRow[]): void {
  const csv = votesToCsv(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
  const filename = `votes-${walletAddress}-${date}.csv`;

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
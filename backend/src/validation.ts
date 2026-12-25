/**
 * Input validation schemas for the notification service.
 *
 * Validates:
 *  - Email addresses (RFC 5322-compatible pattern)
 *  - Webhook URLs (must be HTTPS, no private/loopback IP ranges — SSRF prevention)
 *
 * Exported so they can be reused across any route that accepts these fields.
 */

// ---------------------------------------------------------------------------
// Email validation
// ---------------------------------------------------------------------------

/**
 * RFC 5321-compatible email regex. Rejects obviously malformed addresses while
 * avoiding catastrophic backtracking.
 */
const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validateEmail(value: unknown): ValidationResult {
  if (typeof value !== 'string' || value.trim() === '') {
    return { valid: false, error: 'email must be a non-empty string' };
  }
  if (!EMAIL_RE.test(value.trim())) {
    return { valid: false, error: `"${value}" is not a valid email address` };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Private / reserved IP ranges (SSRF prevention)
// ---------------------------------------------------------------------------

/**
 * Returns true if the hostname resolves to a loopback, link-local, or
 * RFC-1918 private address range that must never be used as a webhook target.
 *
 * Covers:
 *   127.0.0.0/8   – IPv4 loopback
 *   ::1            – IPv6 loopback
 *   10.0.0.0/8    – private
 *   172.16.0.0/12 – private
 *   192.168.0.0/16 – private
 *   169.254.0.0/16 – link-local
 *   fc00::/7       – IPv6 unique local
 *   fe80::/10      – IPv6 link-local
 */
function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');

  // Loopback / localhost names
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0') return true;

  // IPv6 loopback
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;

  // IPv6 unique local (fc00::/7) and link-local (fe80::/10)
  if (/^fe[89ab][0-9a-f]:/i.test(h) || /^fc[0-9a-f]{2}:/i.test(h) || /^fd[0-9a-f]{2}:/i.test(h)) {
    return true;
  }

  // IPv4 dotted-decimal check
  const parts = h.split('.');
  if (parts.length === 4) {
    const [a, b] = parts.map(Number);
    if (a === 127) return true;                         // 127.0.0.0/8
    if (a === 10) return true;                          // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
    if (a === 192 && b === 168) return true;            // 192.168.0.0/16
    if (a === 169 && b === 254) return true;            // 169.254.0.0/16 link-local
    if (a === 0) return true;                           // 0.0.0.0/8
  }

  return false;
}

// ---------------------------------------------------------------------------
// Webhook URL validation
// ---------------------------------------------------------------------------

export function validateWebhookUrl(value: unknown): ValidationResult {
  if (typeof value !== 'string' || value.trim() === '') {
    return { valid: false, error: 'webhookUrl must be a non-empty string' };
  }

  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return { valid: false, error: `"${value}" is not a valid URL` };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: `webhook URL must use HTTPS (got "${parsed.protocol.replace(/:$/, '')}")`,
    };
  }

  if (isPrivateHost(parsed.hostname)) {
    return {
      valid: false,
      error: `webhook URL must not target a private or loopback address (got "${parsed.hostname}")`,
    };
  }

  return { valid: true };
}

// ---------------------------------------------------------------------------
// Notification subscription payload schema
// ---------------------------------------------------------------------------

export interface NotificationSubscription {
  email: string;
  webhookUrl: string;
}

/**
 * Validate a raw notification subscription payload.
 * Returns an array of error strings; empty array means the payload is valid.
 */
export function validateNotificationSubscription(
  payload: unknown
): string[] {
  if (typeof payload !== 'object' || payload === null) {
    return ['request body must be a JSON object'];
  }

  const body = payload as Record<string, unknown>;
  const errors: string[] = [];

  const emailResult = validateEmail(body['email']);
  if (!emailResult.valid && emailResult.error) errors.push(emailResult.error);

  const webhookResult = validateWebhookUrl(body['webhookUrl']);
  if (!webhookResult.valid && webhookResult.error) errors.push(webhookResult.error);

  return errors;
}

// ---------------------------------------------------------------------------
// Proposal comment sanitization & validation
// ---------------------------------------------------------------------------

/** Maximum length (in characters) of a stored proposal comment. */
export const MAX_COMMENT_LENGTH = 2000;

/** Default and maximum page sizes for comment pagination. */
export const DEFAULT_COMMENT_PAGE_SIZE = 20;
export const MAX_COMMENT_PAGE_SIZE = 100;

/**
 * Stellar StrKey public key pattern: 'G' followed by 55 base32 characters.
 */
const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

/**
 * Sanitize raw comment content for storage.
 *
 * - Strips <script>/<style> blocks including their contents
 * - Strips all remaining HTML tags
 * - Removes control characters (except newlines and tabs)
 * - Collapses runs of whitespace (preserving single newlines)
 * - Trims and enforces MAX_COMMENT_LENGTH
 *
 * Non-string input yields an empty string.
 */
export function sanitizeCommentContent(raw: unknown): string {
  if (typeof raw !== 'string') return '';

  let out = raw;

  // Remove script/style blocks including their inner content.
  out = out.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  // Also drop any unclosed script/style opening tags and everything after them.
  out = out.replace(/<(script|style)\b[^>]*>[\s\S]*$/gi, '');
  // Strip all remaining HTML tags.
  out = out.replace(/<[^>]*>/g, '');
  // Remove control characters except \n (0x0A) and \t (0x09).
  // eslint-disable-next-line no-control-regex
  out = out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  // Normalize line endings.
  out = out.replace(/\r\n?/g, '\n');
  // Collapse horizontal whitespace runs to a single space.
  out = out.replace(/[ \t]+/g, ' ');
  // Collapse 3+ consecutive newlines to at most two.
  out = out.replace(/\n{3,}/g, '\n\n');
  // Trim leading/trailing whitespace.
  out = out.trim();

  if (out.length > MAX_COMMENT_LENGTH) {
    out = out.slice(0, MAX_COMMENT_LENGTH).trim();
  }

  return out;
}

export function validateWalletAddress(value: unknown): ValidationResult {
  if (typeof value !== 'string' || value.trim() === '') {
    return { valid: false, error: 'walletAddress must be a non-empty string' };
  }
  if (!STELLAR_ADDRESS_RE.test(value.trim())) {
    return { valid: false, error: 'walletAddress must be a valid Stellar public key' };
  }
  return { valid: true };
}

/**
 * Validate a raw proposal comment payload.
 * Returns an array of error strings; empty array means the payload is valid.
 */
export function validateCommentPayload(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) {
    return ['request body must be a JSON object'];
  }

  const body = payload as Record<string, unknown>;
  const errors: string[] = [];

  const walletResult = validateWalletAddress(body['walletAddress']);
  if (!walletResult.valid && walletResult.error) errors.push(walletResult.error);

  const rawContent = body['content'];
  if (typeof rawContent !== 'string') {
    errors.push('content must be a non-empty string');
  } else {
    if (rawContent.length > MAX_COMMENT_LENGTH * 4) {
      errors.push(`content must not exceed ${MAX_COMMENT_LENGTH} characters`);
    }
    const sanitized = sanitizeCommentContent(rawContent);
    if (sanitized.length === 0) {
      errors.push('content must be a non-empty string');
    } else if (sanitized.length > MAX_COMMENT_LENGTH) {
      errors.push(`content must not exceed ${MAX_COMMENT_LENGTH} characters`);
    }
  }

  return errors;
}

export interface PaginationParams {
  page: number;
  limit: number;
  offset: number;
}

/**
 * Parse and clamp pagination query parameters.
 * `page` is 1-based and at least 1; `limit` is clamped to
 * [1, MAX_COMMENT_PAGE_SIZE] with DEFAULT_COMMENT_PAGE_SIZE as fallback.
 */
export function validatePagination(query: unknown): PaginationParams {
  const q = (typeof query === 'object' && query !== null
    ? query
    : {}) as Record<string, unknown>;

  const parsePositiveInt = (value: unknown, fallback: number): number => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.floor(value);
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      return parseInt(value.trim(), 10);
    }
    return fallback;
  };

  let page = parsePositiveInt(q['page'], 1);
  if (!Number.isFinite(page) || page < 1) page = 1;

  let limit = parsePositiveInt(q['limit'], DEFAULT_COMMENT_PAGE_SIZE);
  if (!Number.isFinite(limit) || limit < 1) limit = DEFAULT_COMMENT_PAGE_SIZE;
  if (limit > MAX_COMMENT_PAGE_SIZE) limit = MAX_COMMENT_PAGE_SIZE;

  return { page, limit, offset: (page - 1) * limit };
}

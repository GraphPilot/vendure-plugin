import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { REPLAY_WINDOW_SECONDS } from '../constants';

export type SignatureFailureReason = 'missing' | 'stale' | 'mismatch' | 'unsupported-version';

export type SignatureResult = { ok: true } | { ok: false; reason: SignatureFailureReason };

export interface SignatureInput {
  method: string;
  /** The request target as received: path plus query string, verbatim. */
  pathAndQuery: string;
  /** The exact body bytes received, before any parsing. Empty for a request without a body. */
  rawBody: Buffer;
  /** Value of the `gp-timestamp` header. */
  timestamp?: string;
  /** Value of the `gp-signature` header. */
  signature?: string;
}

const VERSION_PREFIX = 'v1=';
// Unix seconds as plain digits; 15 digits is far beyond any real clock and keeps Number() exact.
const TIMESTAMP_PATTERN = /^[0-9]{1,15}$/;

/**
 * Builds the canonical string GraphPilot signs:
 * `METHOD\nPATH_AND_QUERY\nTIMESTAMP\nlowercase-hex(SHA-256(raw body))`.
 */
export function canonicalString(
  method: string,
  pathAndQuery: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  return [method.toUpperCase(), pathAndQuery, timestamp, bodyHash].join('\n');
}

/** `v1=` plus Base64 HMAC-SHA256 of the canonical string, keyed with the full key string as UTF-8. */
export function computeSignature(key: string, canonical: string): string {
  return (
    VERSION_PREFIX +
    createHmac('sha256', Buffer.from(key, 'utf8')).update(canonical).digest('base64')
  );
}

/**
 * Verifies a GraphPilot request signature. Any of `keys` may match, so an old and a new key
 * can both be accepted during a rotation. Never throws on malformed input.
 */
export function verifySignature(
  input: SignatureInput,
  keys: string[],
  nowSeconds: number,
): SignatureResult {
  const { timestamp, signature } = input;
  if (!timestamp || !signature) return { ok: false, reason: 'missing' };
  if (!signature.startsWith(VERSION_PREFIX)) return { ok: false, reason: 'unsupported-version' };
  if (!TIMESTAMP_PATTERN.test(timestamp)) return { ok: false, reason: 'stale' };
  if (Math.abs(nowSeconds - Number(timestamp)) > REPLAY_WINDOW_SECONDS) {
    return { ok: false, reason: 'stale' };
  }

  const canonical = canonicalString(input.method, input.pathAndQuery, timestamp, input.rawBody);
  const provided = Buffer.from(signature, 'utf8');
  let matched = false;
  for (const key of keys) {
    const expected = Buffer.from(computeSignature(key, canonical), 'utf8');
    // The length of a valid signature is public (always 47 bytes), so checking it first leaks
    // nothing; timingSafeEqual requires equal lengths and throws otherwise.
    if (expected.length === provided.length && timingSafeEqual(expected, provided)) {
      matched = true;
    }
  }
  return matched ? { ok: true } : { ok: false, reason: 'mismatch' };
}

import { canonicalString, computeSignature } from '../guard/verify-signature';

export interface SignRequestInput {
  /** HTTP method; uppercased before signing. */
  method: string;
  /** Path including the query string, exactly as the request will be sent. */
  pathAndQuery: string;
  /** The exact body bytes that will be sent; use `''` for a request without a body. */
  body: string | Buffer;
  /** A GraphPilot signing key (`gpsk_...`). */
  key: string;
  /** Unix seconds; defaults to now. */
  timestamp?: number;
}

/**
 * Produces the `gp-timestamp` and `gp-signature` headers GraphPilot would add to a request,
 * so tests can send signed requests to an origin protected by the guard.
 */
export function signRequestForTests(input: SignRequestInput): {
  'gp-timestamp': string;
  'gp-signature': string;
} {
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const body = typeof input.body === 'string' ? Buffer.from(input.body, 'utf8') : input.body;
  const canonical = canonicalString(input.method, input.pathAndQuery, timestamp, body);
  return { 'gp-timestamp': timestamp, 'gp-signature': computeSignature(input.key, canonical) };
}

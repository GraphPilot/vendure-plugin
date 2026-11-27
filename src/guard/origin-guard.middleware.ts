import bodyParser from 'body-parser';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger } from '@vendure/core';
import { LOGGER_CTX } from '../constants';
import { SignatureFailureReason, verifySignature } from './verify-signature';

/** Why the guard refused a request: a signature failure, or a body above `maxBodySize`. */
export type GuardFailureReason = SignatureFailureReason | 'body-too-large';

type Req = IncomingMessage & { originalUrl?: string };
type Next = (err?: unknown) => void;

export interface OriginGuardOptions {
  mode: 'shadow' | 'enforce';
  keys: string[];
  /** Value of the `x-graphpilot-bypass-token` header that passes unsigned; unset disables it. */
  bypassToken?: string;
  /** Largest JSON or form body read, in bytes. */
  maxBodySize: number;
  /** Current time in Unix seconds; overridable for tests. */
  now?: () => number;
}

const RAW_BODY = Symbol('graphpilot.rawBody');
const LOG_EVERY = 100;
const BYPASS_HEADER = 'x-graphpilot-bypass-token';
const REASONS: GuardFailureReason[] = [
  'missing',
  'stale',
  'mismatch',
  'unsupported-version',
  'body-too-large',
];

function captureRawBody(req: IncomingMessage, _res: ServerResponse, buf: Buffer): void {
  (req as unknown as Record<symbol, Buffer>)[RAW_BODY] = buf;
  // What NestJS's `rawBody: true` option provides, so code relying on it keeps working.
  (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buf;
}

/** Length-safe constant-time comparison: both sides are hashed to equal-length digests first. */
function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

function isTooLargeError(err: unknown): boolean {
  return (err as { type?: unknown } | undefined)?.type === 'entity.too.large';
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function hasBody(req: IncomingMessage): boolean {
  const length = req.headers['content-length'];
  return req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

/**
 * Returns the exact body bytes, an empty buffer for a request without a body, or `undefined`
 * when the request has a body this guard could not read raw (a content type other than JSON
 * or form data, which the guard leaves unread so downstream handlers still get the stream).
 */
function rawBodyOf(req: IncomingMessage): Buffer | undefined {
  const captured = (req as unknown as Record<symbol, unknown>)[RAW_BODY];
  if (Buffer.isBuffer(captured)) return captured;
  return hasBody(req) ? undefined : Buffer.alloc(0);
}

/** Declared body size above `limit`; `false` when unknown (chunked) or within it. */
function declaredTooLarge(req: IncomingMessage, limit: number): boolean {
  const length = req.headers['content-length'];
  return length !== undefined && /^[0-9]+$/.test(length) && Number(length) > limit;
}

/**
 * Express middleware for the Shop API route that verifies the GraphPilot request signature.
 * In `shadow` mode failures are counted and logged, in `enforce` mode they get a 401.
 */
export function createOriginGuardMiddleware(options: OriginGuardOptions) {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  // Same parsers and options NestJS registers globally (`express.json()` and
  // `express.urlencoded({ extended: true })`), with `maxBodySize` as the limit (default
  // 100kb, NestJS's default) and a `verify` hook that keeps the exact bytes. Running them
  // first on the Shop API route leaves `req.body` as NestJS would parse it; NestJS's own
  // parsers then see a consumed stream and skip.
  const limit = options.maxBodySize;
  const jsonParser = bodyParser.json({ limit, verify: captureRawBody });
  const urlencodedParser = bodyParser.urlencoded({ extended: true, limit, verify: captureRawBody });
  const runParsers = (req: IncomingMessage, res: ServerResponse, done: Next) =>
    jsonParser(req, res, (err?: unknown) => {
      if (err) return done(err);
      urlencodedParser(req, res, done);
    });

  const counts: Record<GuardFailureReason, number> = {
    missing: 0,
    stale: 0,
    mismatch: 0,
    'unsupported-version': 0,
    'body-too-large': 0,
  };
  let total = 0;
  let unreadableBodies = 0;

  function recordFailure(reason: GuardFailureReason, bodyUnreadable: boolean): void {
    counts[reason]++;
    total++;
    if (bodyUnreadable) unreadableBodies++;
    if (total !== 1 && total % LOG_EVERY !== 0) return;
    const breakdown = REASONS.map((r) => `${r}: ${counts[r]}`).join(', ');
    const outcome =
      options.mode === 'enforce'
        ? 'were rejected with 401'
        : 'were let through because requireSignature is not set (shadow mode)';
    const unreadable =
      unreadableBodies > 0
        ? ` ${unreadableBodies} of them had a body that could not be read raw (content type other than JSON or form data), counted as mismatch.`
        : '';
    const tooLarge =
      counts['body-too-large'] > 0
        ? ` ${counts['body-too-large']} of them had a body larger than maxBodySize (${limit} bytes), which the guard does not read; raise maxBodySize if legitimate requests are that large.`
        : '';
    Logger.warn(
      `GraphPilot origin guard: ${total} Shop API requests failed signature verification and ${outcome} (${breakdown}).${unreadable}${tooLarge} Next summary after ${LOG_EVERY} more failures.`,
      LOGGER_CTX,
    );
  }

  function reject(res: ServerResponse, reason: GuardFailureReason): void {
    const body = JSON.stringify({
      errors: [
        {
          message: 'Request signature invalid',
          extensions: { code: 'GRAPHPILOT_SIGNATURE_INVALID', reason },
        },
      ],
    });
    res.statusCode = 401;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', Buffer.byteLength(body));
    res.end(body);
  }

  return function graphPilotOriginGuard(req: Req, res: ServerResponse, next: Next): void {
    // CORS preflights carry no body and no signature; the edge may answer them itself.
    if (req.method === 'OPTIONS') return next();
    // Server-side callers holding the bypass token skip the check. The header is removed so
    // the token does not travel further into Vendure (and its logs).
    const bypass = header(req, BYPASS_HEADER);
    if (bypass !== undefined) {
      delete req.headers[BYPASS_HEADER];
      if (options.bypassToken && safeEqual(bypass, options.bypassToken)) return next();
    }
    // Mounted on the Shop API route, `req.url` is relative to the mount: use the original.
    const pathAndQuery = req.originalUrl ?? req.url ?? '/';

    // A body declared larger than the limit is not read at all, so in shadow mode the stream
    // is still intact for Vendure's own parsers (which may allow more).
    const tooLargeDeclared = declaredTooLarge(req, limit);
    const afterParse = (parseError?: unknown) => {
      const tooLarge = tooLargeDeclared || isTooLargeError(parseError);
      const rawBody = tooLarge ? undefined : rawBodyOf(req);
      const result = verifySignature(
        {
          method: req.method ?? '',
          pathAndQuery,
          rawBody: rawBody ?? Buffer.alloc(0),
          timestamp: header(req, 'gp-timestamp'),
          signature: header(req, 'gp-signature'),
        },
        options.keys,
        now(),
      );
      // Header problems are reported as such. A body that was not read raw can never verify,
      // so it fails closed (too large, or a content type the guard does not read) even if the
      // hash of nothing happened to match.
      const bodyNotRead = rawBody === undefined && (result.ok || result.reason === 'mismatch');
      const reason: GuardFailureReason | undefined = bodyNotRead
        ? tooLarge
          ? 'body-too-large'
          : 'mismatch'
        : result.ok
          ? undefined
          : result.reason;

      if (reason === undefined) return next(parseError);
      recordFailure(reason, bodyNotRead && !tooLarge);
      if (options.mode === 'enforce') return reject(res, reason);
      // Shadow mode: a chunked body over the limit was already consumed by the parser, so its
      // 413 cannot be undone and is passed on; every other request continues unchanged.
      next(parseError);
    };

    if (tooLargeDeclared) return afterParse();
    runParsers(req, res, afterParse);
  };
}

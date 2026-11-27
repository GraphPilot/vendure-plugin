import bodyParser from 'body-parser';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger } from '@vendure/core';
import { LOGGER_CTX } from '../constants';
import { isUnderPath } from '../tagging/tagging.apollo-plugin';
import { SignatureFailureReason, verifySignature } from './verify-signature';

type Req = IncomingMessage & { originalUrl?: string };
type Next = (err?: unknown) => void;

export interface OriginGuardOptions {
  mode: 'shadow' | 'enforce';
  keys: string[];
  bypassPaths: string[];
  /** Current time in Unix seconds; overridable for tests. */
  now?: () => number;
}

const RAW_BODY = Symbol('graphpilot.rawBody');
const LOG_EVERY = 100;
const REASONS: SignatureFailureReason[] = ['missing', 'stale', 'mismatch', 'unsupported-version'];

function captureRawBody(req: IncomingMessage, _res: ServerResponse, buf: Buffer): void {
  (req as unknown as Record<symbol, Buffer>)[RAW_BODY] = buf;
}

// Same parsers and options NestJS registers globally (`express.json()` and
// `express.urlencoded({ extended: true })`, default 100kb limit), plus a `verify` hook
// that keeps the exact bytes. Running them first on the Shop API route leaves the parsed
// `req.body` identical; NestJS's own parsers then see a consumed stream and skip.
const jsonParser = bodyParser.json({ verify: captureRawBody });
const urlencodedParser = bodyParser.urlencoded({ extended: true, verify: captureRawBody });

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

function runParsers(req: IncomingMessage, res: ServerResponse, done: Next): void {
  jsonParser(req, res, (err?: unknown) => {
    if (err) return done(err);
    urlencodedParser(req, res, done);
  });
}

/**
 * Express middleware for the Shop API route that verifies the GraphPilot request signature.
 * In `shadow` mode failures are counted and logged, in `enforce` mode they get a 401.
 */
export function createOriginGuardMiddleware(options: OriginGuardOptions) {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const counts: Record<SignatureFailureReason, number> = {
    missing: 0,
    stale: 0,
    mismatch: 0,
    'unsupported-version': 0,
  };
  let total = 0;
  let unreadableBodies = 0;

  function recordFailure(reason: SignatureFailureReason, bodyUnreadable: boolean): void {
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
    Logger.warn(
      `GraphPilot origin guard: ${total} Shop API requests failed signature verification and ${outcome} (${breakdown}).${unreadable} Next summary after ${LOG_EVERY} more failures.`,
      LOGGER_CTX,
    );
  }

  function reject(res: ServerResponse, reason: SignatureFailureReason): void {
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
    // Mounted on the Shop API route, `req.url` is relative to the mount: use the original.
    const pathAndQuery = req.originalUrl ?? req.url ?? '/';
    if (options.bypassPaths.some((p) => isUnderPath(pathAndQuery, p))) return next();

    runParsers(req, res, (parseError?: unknown) => {
      const rawBody = rawBodyOf(req);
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
      // Header problems are reported as such; a body that could not be read raw can never
      // verify, so it fails closed as a mismatch even if the hash of nothing happened to match.
      const bodyUnreadable = rawBody === undefined && (result.ok || result.reason === 'mismatch');
      const reason: SignatureFailureReason | undefined = bodyUnreadable
        ? 'mismatch'
        : result.ok
          ? undefined
          : result.reason;

      if (reason === undefined) return next(parseError);
      recordFailure(reason, bodyUnreadable);
      if (options.mode === 'enforce') return reject(res, reason);
      next(parseError);
    });
  };
}

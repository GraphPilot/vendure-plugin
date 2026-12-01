import { Logger } from '@vendure/core';
import { LOGGER_CTX, MAX_KEYS_PER_PURGE } from '../constants';
import type { ResolvedOptions } from '../options';
import { describePurgeError } from './purge-errors';

const MAX_KEY_LENGTH = 1024;
const RETRY_DELAYS_MS = [1000, 4000, 16000];
const MAX_RETRY_AFTER_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5000;

type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/** A timer that `signal` ends early, clearing the timer and its listener either way. */
const cancellableSleep: Sleep = (ms, signal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
type Outcome = { ok: true } | { ok: false; message: string };
type RequestOutcome =
  { ok: true } | { ok: false; status?: number; message: string; retryAfterMs?: number };

/** Whether a failed request is worth sending again: no answer, `408`, `429` or `5xx`. */
function isRetryable(status: number | undefined): boolean {
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

/**
 * Reads `Retry-After` (delay in seconds or an HTTP date) as milliseconds, capped at 60 s.
 * `undefined` when the header is missing or unreadable.
 */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  let ms: number;
  if (/^[0-9]+$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const date = Date.parse(trimmed);
    if (Number.isNaN(date)) return undefined;
    ms = Math.max(0, date - now);
  }
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}
/** Result of `purgeOnce`: `status` is the HTTP status when GraphPilot answered. */
export type OnceOutcome = { ok: true } | { ok: false; status?: number; message: string };

/** Sends purges to GraphPilot. `purge()` never rejects: failures are logged and reflected in `healthy`. */
export class PurgeClient {
  private _healthy = true;
  private readonly url: string;
  /** Aborted at shutdown: cancels requests in flight and retry waits, and stops new requests. */
  private readonly aborter = new AbortController();

  constructor(
    private readonly opts: ResolvedOptions,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly sleep: Sleep = cancellableSleep,
  ) {
    this.url = `${opts.apiBaseUrl.replace(/\/+$/, '')}/purge`;
  }

  get healthy(): boolean {
    return this._healthy;
  }

  /**
   * Cancels every request in flight and every retry wait, and makes later purges send nothing.
   * Called when the shutdown drain runs out of time, so the client cannot keep the process alive.
   */
  abort(): void {
    this.aborter.abort();
  }

  private get aborted(): boolean {
    return this.aborter.signal.aborted;
  }

  /**
   * `sleep`, ended early by `abort()`. The race also covers an injected sleep that ignores the
   * signal; its listener is removed however the wait ends, so retries leave none behind.
   */
  private async wait(ms: number): Promise<void> {
    if (this.aborted) return;
    const signal = this.aborter.signal;
    let onAbort: () => void = () => undefined;
    try {
      await Promise.race([
        this.sleep(ms, signal),
        new Promise<void>((resolve) => {
          onAbort = resolve;
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async purge(batch: { keys: string[]; soft: boolean }): Promise<void> {
    try {
      const keys = this.prepareKeys(batch.keys);
      if (keys.length === 0 || this.aborted) return;

      if (this.opts.purgeMode === 'log-only') {
        Logger.info(
          `GraphPilot purge (log-only, soft=${batch.soft}): ${keys.join(', ')}`,
          LOGGER_CTX,
        );
        return;
      }

      let allOk = true;
      for (let i = 0; i < keys.length; i += MAX_KEYS_PER_PURGE) {
        const chunk = keys.slice(i, i + MAX_KEYS_PER_PURGE);
        const outcome = await this.sendWithRetry(chunk, batch.soft);
        if (this.aborted) {
          Logger.warn(
            `GraphPilot purge of ${keys.length - i} key(s) cancelled at shutdown.`,
            LOGGER_CTX,
          );
          return;
        }
        if (!outcome.ok) {
          allOk = false;
          Logger.error(outcome.message, LOGGER_CTX);
        }
      }
      this._healthy = allOk;
    } catch (e) {
      this._healthy = false;
      Logger.error(`GraphPilot purge failed unexpectedly: ${errMessage(e)}`, LOGGER_CTX);
    }
  }

  private prepareKeys(input: string[]): string[] {
    // An empty key would get the whole chunk refused.
    const unique = [...new Set(input)].filter((k) => k.length > 0);
    const valid = unique.filter((k) => k.length <= MAX_KEY_LENGTH);
    const dropped = unique.length - valid.length;
    if (dropped > 0) {
      Logger.warn(
        `Dropped ${dropped} purge key(s) longer than ${MAX_KEY_LENGTH} characters: GraphPilot refuses them.`,
        LOGGER_CTX,
      );
    }
    return valid;
  }

  /**
   * One purge request, no retry, no logging, and `logOnly` does not apply. For `vendure-graphpilot
   * verify` and `purge`, which report the result to the merchant. Never rejects.
   */
  async purgeOnce(batch: { keys: string[]; soft: boolean }): Promise<OnceOutcome> {
    const outcome = await this.sendRequest(batch.keys, batch.soft);
    return outcome.ok
      ? { ok: true }
      : { ok: false, status: outcome.status, message: outcome.message };
  }

  /** One request. `status` is set when GraphPilot answered; without it the call itself failed. */
  private async sendRequest(keys: string[], soft: boolean): Promise<RequestOutcome> {
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ serviceId: this.opts.serviceId, keys, soft }),
        signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), this.aborter.signal]),
      });
      if (res.ok) return { ok: true };
      const body = await res.json().catch(() => undefined);
      return {
        ok: false,
        status: res.status,
        message: describePurgeError(res.status, body),
        retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
      };
    } catch (e) {
      return { ok: false, message: `GraphPilot purge request failed: ${errMessage(e)}.` };
    }
  }

  private async sendWithRetry(keys: string[], soft: boolean): Promise<Outcome> {
    let last = '';
    let retryAfterMs: number | undefined;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) await this.wait(retryAfterMs ?? RETRY_DELAYS_MS[attempt - 1]);
      if (this.aborted) return { ok: false, message: 'GraphPilot purge cancelled at shutdown.' };
      const outcome = await this.sendRequest(keys, soft);
      if (outcome.ok) return outcome;
      last = outcome.message;
      if (!isRetryable(outcome.status)) return outcome;
      retryAfterMs = outcome.retryAfterMs;
    }
    return {
      ok: false,
      message: `${last} Gave up after ${RETRY_DELAYS_MS.length} retries (${keys.length} keys not purged).`,
    };
  }
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

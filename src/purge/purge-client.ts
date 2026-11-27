import { Logger } from '@vendure/core';
import { LOGGER_CTX, MAX_KEYS_PER_PURGE } from '../constants';
import type { ResolvedOptions } from '../options';
import { describePurgeError } from './purge-errors';

const MAX_KEY_LENGTH = 1024;
const RETRY_DELAYS_MS = [1000, 4000, 16000];
const REQUEST_TIMEOUT_MS = 5000;

type Sleep = (ms: number) => Promise<void>;
type Outcome = { ok: true } | { ok: false; message: string };

/** Sends purges to GraphPilot. `purge()` never rejects: failures are logged and reflected in `healthy`. */
export class PurgeClient {
  private _healthy = true;
  private readonly url: string;

  constructor(
    private readonly opts: ResolvedOptions,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly sleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.url = `${opts.apiBaseUrl.replace(/\/+$/, '')}/purge`;
  }

  get healthy(): boolean {
    return this._healthy;
  }

  async purge(batch: { keys: string[]; soft: boolean }): Promise<void> {
    try {
      const keys = this.prepareKeys(batch.keys);
      if (keys.length === 0) return;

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
    const unique = [...new Set(input)];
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

  private async sendWithRetry(keys: string[], soft: boolean): Promise<Outcome> {
    let last = '';
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) await this.sleep(RETRY_DELAYS_MS[attempt - 1]);
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.opts.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ serviceId: this.opts.serviceId, keys, soft }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (res.ok) return { ok: true };
        const body = await res.json().catch(() => undefined);
        last = describePurgeError(res.status, body);
        if (res.status < 500) return { ok: false, message: last };
      } catch (e) {
        last = `GraphPilot purge request failed: ${errMessage(e)}.`;
      }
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

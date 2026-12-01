import { getEventListeners } from 'node:events';
import { Logger } from '@vendure/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveOptions } from '../src/options';
import { PurgeClient } from '../src/purge/purge-client';
import { describePurgeError } from '../src/purge/purge-errors';

const opts = (extra = {}) => resolveOptions({ serviceId: 's', apiKey: 'k', ...extra });
const ok = () => new Response('{"ok":true}', { status: 200 });
const status = (code: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status: code });
const keysOf = (n: number, prefix = 'vc:k') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe('PurgeClient', () => {
  let error: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;
  const sleep = vi.fn(async (_ms: number) => {});

  beforeEach(() => {
    error = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    info = vi.spyOn(Logger, 'info').mockImplementation(() => {});
    sleep.mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  // At shutdown the drain deadline aborts the client, so retries and Retry-After waits cannot
  // outlive it (Codex review, 2026-12-01).
  it('abort() ends a pending retry wait at once and makes later purges send nothing', async () => {
    const fetchImpl = vi.fn(async () => status(503));
    const neverWakes = vi.fn(() => new Promise<void>(() => undefined));
    const client = new PurgeClient(opts(), fetchImpl as any, neverWakes);
    const pending = client.purge({ keys: ['a'], soft: true });
    await vi.waitFor(() => expect(neverWakes).toHaveBeenCalled());
    client.abort();
    await pending;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await client.purge({ keys: ['b'], soft: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('abort() clears the timer of a pending Retry-After wait', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{}', { status: 503, headers: { 'retry-after': '60' } }),
    );
    // The default sleep: a real 60 s timer that must not outlive abort().
    const client = new PurgeClient(opts(), fetchImpl as any);
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    const pending = client.purge({ keys: ['a'], soft: true });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    const before = cleared.mock.calls.length;
    client.abort();
    await pending;
    expect(cleared.mock.calls.length).toBeGreaterThan(before);
  });

  it('leaves no abort listener behind after retries that end normally', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => (++n < 3 ? status(503) : ok()));
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['a'], soft: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(getEventListeners((client as any).aborter.signal, 'abort')).toHaveLength(0);
  });

  it('abort() cancels a request in flight', async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    const pending = client.purge({ keys: ['a'], soft: true });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    client.abort();
    await pending;
    expect(signal?.aborted).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('splits 2500 unique keys into 3 calls and dedups before counting', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    const keys = [...keysOf(2500), ...keysOf(2500)];
    await client.purge({ keys, soft: false });
    const sizes = fetchImpl.mock.calls.map((c: any) => JSON.parse(c[1].body).keys.length);
    expect(sizes).toEqual([1000, 1000, 500]);
  });

  it('sends the exact body, header and URL', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts({ apiBaseUrl: 'http://x.test' }), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a', 'vc:b'], soft: true });
    const [url, init] = fetchImpl.mock.calls[0] as any;
    expect(url).toBe('http://x.test/purge');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"serviceId":"s","keys":["vc:a","vc:b"],"soft":true}');
    expect(init.headers.authorization).toBe('Bearer k');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('does not produce a double slash when apiBaseUrl has a trailing slash', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(
      opts({ apiBaseUrl: 'http://x.test//' }),
      fetchImpl as any,
      sleep,
    );
    await client.purge({ keys: ['vc:a'], soft: false });
    expect((fetchImpl.mock.calls[0] as any)[0]).toBe('http://x.test/purge');
  });

  it('never sends an empty key list', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: [], soft: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('drops keys over 1024 characters with a warning', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a', 'x'.repeat(1025)], soft: false });
    expect(JSON.parse((fetchImpl.mock.calls[0] as any)[1].body).keys).toEqual(['vc:a']);
    expect(warn).toHaveBeenCalledTimes(1);
    await client.purge({ keys: ['x'.repeat(1025)], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('log-only mode makes no fetch call and logs the keys', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts({ logOnly: true }), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a', 'vc:b'], soft: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    const logged = info.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('vc:a');
    expect(logged).toContain('vc:b');
  });

  it('retries 5xx 3 times with 1000, 4000, 16000 ms then logs one error', async () => {
    const fetchImpl = vi.fn(async () => status(503));
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 4000, 16000]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(client.healthy).toBe(false);
  });

  it('retries network errors and recovers', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000]);
    expect(error).not.toHaveBeenCalled();
    expect(client.healthy).toBe(true);
  });

  it.each([
    [401, 'GRAPHPILOT_API_KEY'],
    [403, 'cache:purge'],
    [404, 'GRAPHPILOT_SERVICE_ID'],
  ])('does not retry %i and flips health, then recovers', async (code, advice) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(status(code)).mockResolvedValue(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    expect(client.healthy).toBe(true);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain(advice);
    expect(client.healthy).toBe(false);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(client.healthy).toBe(true);
  });

  it('drops empty keys, and sends nothing when only empty keys are left', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['', 'vc:a', ''], soft: false });
    expect(JSON.parse((fetchImpl.mock.calls[0] as any)[1].body).keys).toEqual(['vc:a']);
    await client.purge({ keys: [''], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([408, 429])('retries %i with the backoff when there is no Retry-After', async (code) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(status(code)).mockResolvedValue(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000]);
    expect(error).not.toHaveBeenCalled();
    expect(client.healthy).toBe(true);
  });

  it('gives up on 429 after 3 retries', async () => {
    const fetchImpl = vi.fn(async () => status(429));
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(error).toHaveBeenCalledTimes(1);
    expect(client.healthy).toBe(false);
  });

  const withRetryAfter = (code: number, value: string) =>
    new Response('{}', { status: code, headers: { 'retry-after': value } });

  it.each([
    ['seconds on 429', 429, '7', 7000],
    ['seconds on 503', 503, '5', 5000],
    ['seconds, capped at 60 s', 429, '3600', 60000],
    ['zero seconds', 429, '0', 0],
  ])('honors Retry-After in %s', async (_n, code, value, expected) => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(withRetryAfter(code, value))
      .mockResolvedValue(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([expected]);
  });

  it('honors Retry-After as an HTTP date, capped at 60 s', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(withRetryAfter(429, new Date(now + 20_000).toUTCString()))
      .mockResolvedValueOnce(withRetryAfter(429, new Date(now + 600_000).toUTCString()))
      .mockResolvedValueOnce(withRetryAfter(429, new Date(now - 5_000).toUTCString()))
      .mockResolvedValue(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([20000, 60000, 0]);
  });

  it('falls back to the backoff for an unreadable Retry-After', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(withRetryAfter(429, 'soon'))
      .mockResolvedValue(ok());
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000]);
  });

  it('does not retry other 4xx', async () => {
    const fetchImpl = vi.fn(async () => status(400));
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await client.purge({ keys: ['vc:a'], soft: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('never rejects, even if fetch throws synchronously', async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error('boom');
    });
    const client = new PurgeClient(opts(), fetchImpl as any, sleep);
    await expect(client.purge({ keys: ['vc:a'], soft: false })).resolves.toBeUndefined();
    expect(client.healthy).toBe(false);
  });
});

describe('describePurgeError', () => {
  it('names the fix per status', () => {
    expect(describePurgeError(401, {})).toContain('GRAPHPILOT_API_KEY');
    expect(describePurgeError(403, {})).toContain('cache:purge');
    expect(describePurgeError(404, {})).toContain("key's organization");
    expect(describePurgeError(500, {})).toContain('500');
  });
});

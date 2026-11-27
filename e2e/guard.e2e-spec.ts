import { Logger } from '@vendure/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { signRequestForTests } from '../src/testing';
import { createEnv, initialData, productsCsvPath } from './setup';

const BASE = 'http://localhost:3050';
const KEY = 'gpsk_e2e_signing_key';
// deliberately not what JSON.stringify would produce, so a re-serialized body cannot verify
const BODY = '{ "query" :  "{ activeChannel { code } }" }';

function send(
  path: string,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {},
) {
  const method = init.method ?? 'POST';
  return fetch(BASE + path, {
    method,
    body: method === 'GET' || method === 'OPTIONS' ? undefined : (init.body ?? BODY),
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

async function reasonOf(res: Response): Promise<string> {
  const body = (await res.json()) as { errors: { extensions: { reason: string } }[] };
  return body.errors[0].extensions.reason;
}

function signedHeaders(method: string, pathAndQuery: string, body: string) {
  return signRequestForTests({ method, pathAndQuery, body, key: KEY });
}

describe('origin guard in enforce mode', () => {
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    env = createEnv([
      GraphPilotPlugin.init({
        signingKey: ['gpsk_old_key', KEY],
        requireSignature: true,
        bypassPaths: ['/shop-api/health'],
      }),
    ]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
  }, 120_000);

  afterAll(async () => {
    await env.server.destroy();
  });

  it('rejects an unsigned Shop API request with a JSON 401', async () => {
    const res = await send('/shop-api');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({
      errors: [
        {
          message: 'Request signature invalid',
          extensions: { code: 'GRAPHPILOT_SIGNATURE_INVALID', reason: 'missing' },
        },
      ],
    });
  });

  it('passes a signed Shop API request verified over the raw body bytes', async () => {
    const res = await send('/shop-api', { headers: signedHeaders('POST', '/shop-api', BODY) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { activeChannel: { code: '__default_channel__' } } });
  });

  it('accepts upper-case header names', async () => {
    const h = signedHeaders('POST', '/shop-api', BODY);
    const res = await send('/shop-api', {
      headers: { 'GP-Timestamp': h['gp-timestamp'], 'GP-Signature': h['gp-signature'] },
    });
    expect(res.status).toBe(200);
  });

  it('rejects a signed body sent with different whitespace as mismatch', async () => {
    const res = await send('/shop-api', {
      body: BODY.replace(' :  ', ':'),
      headers: signedHeaders('POST', '/shop-api', BODY),
    });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('mismatch');
  });

  it('rejects a stale signature', async () => {
    const h = signRequestForTests({
      method: 'POST',
      pathAndQuery: '/shop-api',
      body: BODY,
      key: KEY,
      timestamp: Math.floor(Date.now() / 1000) - 301,
    });
    const res = await send('/shop-api', { headers: h });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('stale');
  });

  it('passes a signed GET with a query string', async () => {
    const path = '/shop-api?query=' + encodeURIComponent('{ activeChannel { code } }');
    const res = await send(path, {
      method: 'GET',
      headers: { ...signedHeaders('GET', path, ''), 'apollo-require-preflight': 'true' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { activeChannel: { code: '__default_channel__' } } });
  });

  it('rejects a signature for a different query string', async () => {
    const path = '/shop-api?query=' + encodeURIComponent('{ activeChannel { code } }');
    const res = await send(path + '&x=1', {
      method: 'GET',
      headers: { ...signedHeaders('GET', path, ''), 'apollo-require-preflight': 'true' },
    });
    expect(res.status).toBe(401);
  });

  it('rejects an unsigned body with a non-JSON content type as missing', async () => {
    const res = await send('/shop-api', { headers: { 'content-type': 'text/plain' } });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('missing');
  });

  it('fails closed on a signed body it cannot read raw', async () => {
    const res = await send('/shop-api', {
      headers: { ...signedHeaders('POST', '/shop-api', BODY), 'content-type': 'text/plain' },
    });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('mismatch');
  });

  it('rejects an unsigned malformed JSON body with 401, not a parser error', async () => {
    const res = await send('/shop-api', { body: '{not json' });
    expect(res.status).toBe(401);
  });

  it('lets OPTIONS preflight requests through unsigned', async () => {
    const res = await send('/shop-api', {
      method: 'OPTIONS',
      headers: { origin: 'http://example.com', 'access-control-request-method': 'POST' },
    });
    expect(res.status).not.toBe(401);
  });

  it('does not guard the Admin API', async () => {
    const res = await send('/admin-api');
    expect(res.status).toBe(200);
  });

  it('lets a bypassPaths entry through unsigned', async () => {
    // Vendure's Apollo route also answers below the Shop API path
    const res = await send('/shop-api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { activeChannel: { code: '__default_channel__' } } });
  });

  it('matches bypassPaths on segment boundaries', async () => {
    expect((await send('/shop-api/healthz')).status).toBe(401);
    expect((await send('/shop-api/health/x')).status).not.toBe(401);
  });
});

describe('origin guard in shadow mode', () => {
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    env = createEnv([GraphPilotPlugin.init({ signingKey: KEY })]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await env.server.destroy();
  });

  it('passes unsigned requests and warns on the 1st and every 100th failure', async () => {
    const warn = vi.spyOn(Logger, 'warn');
    const guardWarnings = () =>
      warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('signature'));

    const first = await send('/shop-api');
    expect(first.status).toBe(200);
    expect(guardWarnings()).toHaveLength(1);
    expect(guardWarnings()[0]).toContain('missing: 1');

    // one more failure with a different reason
    const stale = await send('/shop-api', {
      headers: { 'gp-timestamp': '1', 'gp-signature': 'v1=AAAA' },
    });
    expect(stale.status).toBe(200);
    expect(guardWarnings()).toHaveLength(1);

    for (let i = 0; i < 98; i++) {
      const res = await send('/shop-api');
      expect(res.status).toBe(200);
    }
    expect(guardWarnings()).toHaveLength(2);
    expect(guardWarnings()[1]).toContain('missing: 99');
    expect(guardWarnings()[1]).toContain('stale: 1');
    expect(guardWarnings()[1]).toContain('100');

    const signed = await send('/shop-api', { headers: signedHeaders('POST', '/shop-api', BODY) });
    expect(signed.status).toBe(200);
    expect(guardWarnings()).toHaveLength(2);
    for (const message of guardWarnings()) {
      expect(message).not.toContain(KEY);
      expect(message).not.toContain('v1=');
    }
  });
});

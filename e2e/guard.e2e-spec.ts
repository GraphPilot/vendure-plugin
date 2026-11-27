import { Logger } from '@vendure/core';
import bodyParser from 'body-parser';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { signRequestForTests } from '../src/testing';
import { createEnv, initialData, productsCsvPath } from './setup';

const BASE = 'http://localhost:3050';
const KEY = 'gpsk_e2e_signing_key';
// deliberately not what JSON.stringify would produce, so a re-serialized body cannot verify
const BODY = '{ "query" :  "{ activeChannel { code } }" }';
const BYPASS_TOKEN = 'storefront-bypass-token-e2e';
// 150kb of padding in an unused variable: above the 100kb default, below 1mb
const BIG_BODY = JSON.stringify({
  query: '{ activeChannel { code } }',
  variables: { pad: 'x'.repeat(150 * 1024) },
});
const CHANNEL = { data: { activeChannel: { code: '__default_channel__' } } };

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

/** POST with `transfer-encoding: chunked`, so the size is unknown until the body is read. */
function sendChunked(path: string, body: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      BASE + path,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    // two writes without a content-length make Node use chunked encoding
    req.write(body.slice(0, 1000));
    req.end(body.slice(1000));
  });
}

function logSpies() {
  return (['error', 'warn', 'info', 'verbose', 'debug'] as const).map((level) =>
    vi.spyOn(Logger, level),
  );
}

function loggedText(spies: ReturnType<typeof logSpies>): string {
  return spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' '))).join('\n');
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
        bypassToken: BYPASS_TOKEN,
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

  it('refuses a signed request with a repeated channel token parameter with 400', async () => {
    const path = '/shop-api?vendure-token=a&vendure-token=b';
    const res = await send(path, { headers: signedHeaders('POST', path, BODY) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: { extensions: { code: string } }[] };
    expect(body.errors[0].extensions.code).toBe('GRAPHPILOT_DUPLICATE_PARAMETER');
  });

  it('does not guard the Admin API', async () => {
    const res = await send('/admin-api');
    expect(res.status).toBe(200);
  });

  it('lets a request with the bypass token through unsigned', async () => {
    const res = await send('/shop-api', { headers: { 'x-graphpilot-bypass-token': BYPASS_TOKEN } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(CHANNEL);
  });

  it('rejects a wrong or missing bypass token and never logs it', async () => {
    const spies = logSpies();
    try {
      for (const token of ['wrong', BYPASS_TOKEN + 'x', BYPASS_TOKEN.slice(0, -1), '']) {
        const res = await send('/shop-api', { headers: { 'x-graphpilot-bypass-token': token } });
        expect(res.status).toBe(401);
        expect(await reasonOf(res)).toBe('missing');
      }
      const ok = await send('/shop-api', {
        headers: { 'x-graphpilot-bypass-token': BYPASS_TOKEN },
      });
      expect(ok.status).toBe(200);
      const text = loggedText(spies);
      expect(text).not.toContain('storefront-bypass');
      expect(text).not.toContain('wrong');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('rejects a signed body above the default 100kb as body-too-large', async () => {
    const res = await send('/shop-api', {
      body: BIG_BODY,
      headers: signedHeaders('POST', '/shop-api', BIG_BODY),
    });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('body-too-large');
  });

  it('rejects a chunked signed body above the limit as body-too-large', async () => {
    const res = await sendChunked(
      '/shop-api',
      BIG_BODY,
      signedHeaders('POST', '/shop-api', BIG_BODY),
    );
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body).errors[0].extensions.reason).toBe('body-too-large');
  });

  it('reports a header problem before the body size', async () => {
    const res = await send('/shop-api', { body: BIG_BODY });
    expect(res.status).toBe(401);
    expect(await reasonOf(res)).toBe('missing');
  });
});

describe('origin guard with maxBodySize', () => {
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    env = createEnv([
      GraphPilotPlugin.init({ signingKey: KEY, requireSignature: true, maxBodySize: '1mb' }),
    ]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
  }, 120_000);

  afterAll(async () => {
    await env.server.destroy();
  });

  it('accepts a 150kb signed body with maxBodySize 1mb', async () => {
    const res = await send('/shop-api', {
      body: BIG_BODY,
      headers: signedHeaders('POST', '/shop-api', BIG_BODY),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(CHANNEL);
  });
});

describe('origin guard in shadow mode', () => {
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    // a merchant raising the body limit the way Vendure documents it
    env = createEnv([GraphPilotPlugin.init({ signingKey: KEY })], {
      middleware: [{ route: '/', handler: bodyParser.json({ limit: '1mb' }), beforeListen: true }],
    });
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await env.server.destroy();
  });

  it('passes failing requests and warns on the 1st and every 100th failure', async () => {
    const warn = vi.spyOn(Logger, 'warn');
    const guardWarnings = () =>
      warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('signature'));

    // maxBodySize unset: a 150kb body behaves as without the guard (the merchant parser takes it)
    const big = await send('/shop-api', {
      body: BIG_BODY,
      headers: signedHeaders('POST', '/shop-api', BIG_BODY),
    });
    expect(big.status).toBe(200);
    expect(await big.json()).toEqual(CHANNEL);
    expect(guardWarnings()).toHaveLength(1);
    expect(guardWarnings()[0]).toContain('body-too-large: 1');
    expect(guardWarnings()[0]).toContain('maxBodySize');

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
    expect(guardWarnings()[1]).toContain('missing: 98');
    expect(guardWarnings()[1]).toContain('stale: 1');
    expect(guardWarnings()[1]).toContain('body-too-large: 1');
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

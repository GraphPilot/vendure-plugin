import type { RuntimeVendureConfig } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createDuplicateParameterMiddleware,
  registerDuplicateParameterCheck,
} from '../src/guard/duplicate-parameter.middleware';

function call(originalUrl: string, method = 'GET') {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, unknown>,
    body: '',
    setHeader(name: string, value: unknown) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body: string) {
      this.body = body;
    },
  };
  const next = vi.fn();
  const middleware = createDuplicateParameterMiddleware([
    'languageCode',
    'currencyCode',
    'vendure-token',
  ]);
  middleware({ method, originalUrl, url: '/', headers: {} } as any, res as any, next);
  return { res, next };
}

describe('duplicate parameter middleware', () => {
  it.each([
    '/shop-api?languageCode=de&languageCode=xx',
    '/shop-api?currencyCode=EUR&currencyCode=USD',
    '/shop-api?vendure-token=a&vendure-token=b',
    '/shop-api?languageCode=de&language%43ode=xx',
    '/shop-api?languageCode=de&languageCode=de',
    '/shop-api?languageCode=&languageCode=de',
  ])('answers 400 for %s', (url) => {
    const { res, next } = call(url);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    const body = JSON.parse(res.body);
    expect(body.errors[0].extensions.code).toBe('GRAPHPILOT_DUPLICATE_PARAMETER');
    expect(body.errors[0].message).toMatch(/more than once/);
  });

  const pairs = (n: number) => Array.from({ length: n }, (_, i) => `k${i}=1`).join('&');

  it.each([
    // Express's parser keeps 1000 pairs, so Vendure would not see a parameter after them.
    `/shop-api?${pairs(1000)}&languageCode=de`,
    `/shop-api?${pairs(1000)}&languageCode=de&languageCode=xx`,
    `/shop-api?${pairs(1001)}`,
    // Empty pairs count too: Express's parser counts them against its limit.
    `/shop-api?${'&'.repeat(1000)}languageCode=de`,
  ])('answers 400 for more than 1000 query pairs (%#)', (url) => {
    const { res, next } = call(url);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(JSON.parse(res.body)).toEqual({
      errors: [
        {
          message: 'Query string has more than 1000 parameters',
          extensions: { code: 'GRAPHPILOT_TOO_MANY_PARAMETERS' },
        },
      ],
    });
  });

  it('passes exactly 1000 query pairs', () => {
    const { next } = call(`/shop-api?${pairs(999)}&languageCode=de`);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('names the repeated parameter', () => {
    const { res } = call('/shop-api?currencyCode=EUR&currencyCode=USD');
    expect(JSON.parse(res.body).errors[0].extensions.parameter).toBe('currencyCode');
  });

  it.each([
    '/shop-api',
    '/shop-api?languageCode=de&currencyCode=EUR&vendure-token=x',
    '/shop-api?query=%7B%20a%20%7D&other=1&other=2',
    '/shop-api?languagecode=de&languageCode=xx',
  ])('passes %s', (url) => {
    const { res, next } = call(url);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
  });

  it('passes OPTIONS preflights', () => {
    const { next } = call('/shop-api?languageCode=de&languageCode=xx', 'OPTIONS');
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('registerDuplicateParameterCheck', () => {
  const config = (shopApiPath: string, channelTokenKey = 'vendure-token') =>
    ({
      apiOptions: { shopApiPath, adminApiPath: 'admin-api', channelTokenKey, middleware: [] },
    }) as unknown as RuntimeVendureConfig;

  it('prepends a beforeListen middleware on the Shop API route, once', () => {
    const c = config('/shop-api/');
    registerDuplicateParameterCheck(c);
    registerDuplicateParameterCheck(c);
    expect(c.apiOptions.middleware).toHaveLength(1);
    expect(c.apiOptions.middleware[0]).toMatchObject({ route: '/shop-api', beforeListen: true });
  });

  it('checks the configured channel token key', () => {
    const c = config('shop-api', 'x-channel');
    registerDuplicateParameterCheck(c);
    const res = { statusCode: 200, setHeader() {}, end() {} };
    const next = vi.fn();
    (c.apiOptions.middleware[0].handler as any)(
      { method: 'GET', originalUrl: '/shop-api?x-channel=a&x-channel=b', headers: {} } as any,
      res as any,
      next,
    );
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('on a root Shop API path, leaves the Admin API alone', () => {
    const c = config('/');
    registerDuplicateParameterCheck(c);
    const handler = c.apiOptions.middleware[0].handler as any;
    const run = (originalUrl: string) => {
      const res = { statusCode: 200, setHeader() {}, end() {} };
      const next = vi.fn();
      handler({ method: 'GET', originalUrl, headers: {} } as any, res as any, next);
      return res.statusCode;
    };
    expect(run('/admin-api?languageCode=de&languageCode=xx')).toBe(200);
    expect(run('/?languageCode=de&languageCode=xx')).toBe(400);
  });
});

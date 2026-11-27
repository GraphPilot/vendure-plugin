import type { RuntimeVendureConfig } from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { registerOriginGuard } from '../src/guard/register-origin-guard';
import { resolveOptions } from '../src/options';

function config(shopApiPath: string, middleware: unknown[] = []) {
  return { apiOptions: { shopApiPath, middleware } } as unknown as RuntimeVendureConfig;
}

describe('registerOriginGuard', () => {
  it('prepends a beforeListen guard on the Shop API route', () => {
    const existing = { route: '/', handler: () => undefined, beforeListen: true };
    const c = config('shop-api', [existing]);
    registerOriginGuard(c, resolveOptions({ signingKey: 'k' }));
    expect(c.apiOptions.middleware).toHaveLength(2);
    expect(c.apiOptions.middleware[0]).toMatchObject({ route: '/shop-api', beforeListen: true });
    expect(c.apiOptions.middleware[1]).toBe(existing);
  });

  it('normalizes slashes in the Shop API path', () => {
    const c = config('/api/shop/');
    registerOriginGuard(c, resolveOptions({ signingKey: 'k' }));
    expect(c.apiOptions.middleware[0]).toMatchObject({ route: '/api/shop' });
  });

  it('registers nothing when the guard is off', () => {
    const c = config('shop-api');
    registerOriginGuard(c, resolveOptions({}));
    expect(c.apiOptions.middleware).toHaveLength(0);
  });

  it.each(['/', '', '//'])('does not mount on the root path %j and warns', (shopApiPath) => {
    const c = config(shopApiPath);
    const options = resolveOptions({ signingKey: 'k', requireSignature: true });
    registerOriginGuard(c, options);
    expect(c.apiOptions.middleware).toHaveLength(0);
    expect(options.warnings.some((w) => w.includes('origin guard is not active'))).toBe(true);
  });
});

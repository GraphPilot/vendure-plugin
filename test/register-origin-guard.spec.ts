import type { RuntimeVendureConfig } from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { originGuardWarning, registerOriginGuard } from '../src/guard/register-origin-guard';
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

  it.each(['/', '', '//'])(
    'does not mount on the root path %j, and leaves the warning to bootstrap',
    (shopApiPath) => {
      const c = config(shopApiPath);
      const options = resolveOptions({ signingKey: 'k', requireSignature: true });
      const before = [...options.warnings];
      registerOriginGuard(c, options);
      expect(c.apiOptions.middleware).toHaveLength(0);
      expect(options.warnings).toEqual(before);
      expect(originGuardWarning(shopApiPath, options)).toContain('origin guard is not active');
    },
  );

  it('has no guard warning for a Shop API path or when the guard is off', () => {
    expect(originGuardWarning('shop-api', resolveOptions({ signingKey: 'k' }))).toBeUndefined();
    expect(originGuardWarning('/', resolveOptions({}))).toBeUndefined();
  });

  it('mounts the guard once when called twice on the same config', () => {
    const c = config('shop-api');
    const options = resolveOptions({ signingKey: 'k' });
    registerOriginGuard(c, options);
    registerOriginGuard(c, options);
    expect(c.apiOptions.middleware).toHaveLength(1);
  });
});

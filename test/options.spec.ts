import { describe, expect, it } from 'vitest';
import { resolveOptions } from '../src/options';

const keys = { serviceId: 'svc', apiKey: 'key' };

describe('resolveOptions', () => {
  it('uses log-only purge mode and warns when apiKey is missing', () => {
    const r = resolveOptions({ serviceId: 'svc' });
    expect(r.purgeMode).toBe('log-only');
    expect(r.warnings.some((w) => w.includes('GraphPilot purges are logged, not sent'))).toBe(true);
  });

  it('uses log-only purge mode and warns when serviceId is missing', () => {
    const r = resolveOptions({ apiKey: 'key' });
    expect(r.purgeMode).toBe('log-only');
    expect(r.warnings.some((w) => w.includes('GraphPilot purges are logged, not sent'))).toBe(true);
  });

  it('sends purges when both keys are set', () => {
    const r = resolveOptions(keys);
    expect(r.purgeMode).toBe('send');
    expect(r.warnings.some((w) => w.includes('purges are logged'))).toBe(false);
  });

  it('uses log-only when logOnly is true even with keys', () => {
    expect(resolveOptions({ ...keys, logOnly: true }).purgeMode).toBe('log-only');
  });

  it('turns the guard off with a warning when no signingKey is set', () => {
    const r = resolveOptions(keys);
    expect(r.guardMode).toBe('off');
    expect(r.warnings.some((w) => w.includes('signingKey'))).toBe(true);
  });

  it('uses shadow guard mode with a key and requireSignature unset', () => {
    expect(resolveOptions({ ...keys, signingKey: 'a' }).guardMode).toBe('shadow');
  });

  it('uses enforce guard mode when requireSignature is true', () => {
    expect(resolveOptions({ ...keys, signingKey: 'a', requireSignature: true }).guardMode).toBe(
      'enforce',
    );
  });

  it('throws when requireSignature is true without a signingKey', () => {
    expect(() => resolveOptions({ ...keys, requireSignature: true })).toThrow(/signingKey/);
    expect(() => resolveOptions({ ...keys, requireSignature: true, signingKey: [] })).toThrow(
      Error,
    );
  });

  it('normalizes signingKey to signingKeys', () => {
    expect(resolveOptions({ ...keys, signingKey: 'a' }).signingKeys).toEqual(['a']);
    expect(resolveOptions({ ...keys, signingKey: ['a', 'b'] }).signingKeys).toEqual(['a', 'b']);
    expect(resolveOptions(keys).signingKeys).toEqual([]);
  });

  it('fills defaults', () => {
    const r = resolveOptions({});
    expect(r.bufferTimeMs).toBe(2000);
    expect(r.searchRepurgeDelayMs).toBe(30000);
    expect(r.exportDir).toBe('./graphpilot');
    expect(r.apiBaseUrl).toBe('https://api.graphpilot.io');
    expect(r.bypassPaths).toEqual([]);
    expect(r.purgeRules.length).toBeGreaterThan(0);
    expect(r.cache.defaults).toEqual({ maxAge: 3600, swr: 86400 });
    expect(r.cache.overrides).toEqual({});
    expect(r.cache.allowCustomPricing).toBe(false);
  });

  it('keeps user supplied values over defaults', () => {
    const r = resolveOptions({
      bufferTimeMs: 5,
      apiBaseUrl: 'http://localhost:1',
      cache: { defaults: { maxAge: 1, swr: 2 } },
    });
    expect(r.bufferTimeMs).toBe(5);
    expect(r.apiBaseUrl).toBe('http://localhost:1');
    expect(r.cache.defaults).toEqual({ maxAge: 1, swr: 2 });
  });
});

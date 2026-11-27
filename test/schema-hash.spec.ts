import { buildSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { canonicalSdl, schemaHash } from '../src/export/schema-hash';
import type { CacheOptions } from '../src/options';

const cache: Required<CacheOptions> = {
  defaults: { maxAge: 3600, swr: 86400 },
  overrides: {},
  release: [],
  channels: [],
  languages: [],
  currencies: [],
  allowCustomPricing: false,
};

const sdl = 'type Query { a: String }';

describe('schemaHash', () => {
  it('is a sha256 hex digest and deterministic', () => {
    const hash = schemaHash(sdl, cache);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(schemaHash(sdl, { ...cache })).toBe(hash);
  });

  it('changes with the SDL', () => {
    expect(schemaHash('type Query { b: String }', cache)).not.toBe(schemaHash(sdl, cache));
  });

  it('changes with every export-relevant cache option', () => {
    const hash = schemaHash(sdl, cache);
    const variants: Partial<Required<CacheOptions>>[] = [
      { defaults: { maxAge: 60, swr: 86400 } },
      { overrides: { Product: { maxAge: 10 } } },
      { release: ['Product.customFields.a'] },
      { channels: ['tok'] },
      { languages: ['de'] },
      { currencies: ['EUR'] },
      { allowCustomPricing: true },
    ];
    for (const variant of variants) {
      expect(schemaHash(sdl, { ...cache, ...variant }), JSON.stringify(variant)).not.toBe(hash);
    }
  });

  it('changes with the Shop API path, the channel token key and the Vendure facts', () => {
    const hash = schemaHash(sdl, cache, {
      shopApiPath: 'shop-api',
      channelTokenKey: 'vendure-token',
    });
    expect(
      schemaHash(sdl, cache, { shopApiPath: 'store', channelTokenKey: 'vendure-token' }),
    ).not.toBe(hash);
    expect(schemaHash(sdl, cache, { shopApiPath: 'shop-api', channelTokenKey: 'tok' })).not.toBe(
      hash,
    );
    expect(
      schemaHash(sdl, cache, {
        shopApiPath: 'shop-api',
        channelTokenKey: 'vendure-token',
        facts: { customTaxZoneStrategy: true, customPriceStrategy: false },
      }),
    ).not.toBe(hash);
  });

  it('ignores the order of list entries and override keys', () => {
    const a = {
      ...cache,
      languages: ['en', 'de'],
      overrides: { A: { maxAge: 1 }, B: { maxAge: 2 } },
    };
    const b = {
      ...cache,
      languages: ['de', 'en'],
      overrides: { B: { maxAge: 2 }, A: { maxAge: 1 } },
    };
    expect(schemaHash(sdl, a)).toBe(schemaHash(sdl, b));
  });
});

describe('canonicalSdl', () => {
  it('prints the same SDL whatever the type order', () => {
    const one = buildSchema('type Query { a: A b: B } type A { x: Int } type B { y: Int }');
    const two = buildSchema('type B { y: Int } type Query { b: B a: A } type A { x: Int }');
    expect(canonicalSdl(one)).toBe(canonicalSdl(two));
  });
});

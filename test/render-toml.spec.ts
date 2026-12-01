import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { renderToml, type RenderTomlInput } from '../src/export/render-toml';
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

const base: RenderTomlInput = {
  shopApiPath: 'shop-api',
  channelTokenKey: 'vendure-token',
  cache,
  schemaHash: 'a'.repeat(64),
  versions: { plugin: '1.2.3', vendure: '3.8.2' },
};

interface Vary {
  name: string;
  value: string;
  pass_to_origin?: string;
  scope_only?: boolean;
}

interface ParsedToml {
  request: {
    graphql_paths: string[];
    introspection: string;
    max_document_bytes: number;
    max_selections: number;
    max_query_depth: { client_document: number; registered_document: number };
  };
  cache: { policy: { bypass?: string; vary: Vary[] } };
  response: { surrogate_key_header: boolean };
  surrogate_key?: unknown;
}

function render(input: Partial<RenderTomlInput> = {}): { text: string; toml: ParsedToml } {
  const text = renderToml({ ...base, ...input });
  return { text, toml: parse(text) as unknown as ParsedToml };
}

function vary(toml: ParsedToml, name: string): Vary {
  const rule = toml.cache.policy.vary.find((v) => v.name === name);
  if (!rule) throw new Error(`no vary rule ${name}`);
  return rule;
}

describe('renderToml', () => {
  it('renders the default export', () => {
    const { text } = render();
    expect(text).toMatchSnapshot();
  });

  it('serves GraphQL on the Shop API path, with a leading slash', () => {
    expect(render().toml.request.graphql_paths).toEqual(['/shop-api']);
    expect(render({ shopApiPath: '/store/api' }).toml.request.graphql_paths).toEqual([
      '/store/api',
    ]);
  });

  it('partitions by channel token, query parameter first like Vendure, then header', () => {
    const rule = vary(render().toml, 'x-vc-channel');
    expect(rule.value).toBe("query:vendure-token || header:vendure-token || '__default'");
    // Every cached response is partitioned, and Vendure still receives its own token.
    expect(rule.scope_only).toBeUndefined();
    expect(rule.pass_to_origin).toBeUndefined();
  });

  it('uses a custom channelTokenKey', () => {
    const rule = vary(render({ channelTokenKey: 'x-shop-channel' }).toml, 'x-vc-channel');
    expect(rule.value).toBe("query:x-shop-channel || header:x-shop-channel || '__default'");
  });

  it('partitions by language and currency query parameters with a fallback', () => {
    const { toml } = render();
    expect(vary(toml, 'x-vc-language').value).toBe("query:languageCode || '__default'");
    expect(vary(toml, 'x-vc-currency').value).toBe("query:currencyCode || '__default'");
    expect(toml.cache.policy.vary.map((v) => v.name)).toEqual([
      'x-vc-channel',
      'x-vc-language',
      'x-vc-currency',
    ]);
  });

  it('bypasses the cache for an empty channel token query parameter, which Vendure ignores', () => {
    expect(render().toml.cache.policy.bypass).toBe("query:vendure-token == ''");
  });

  it('bypasses the cache for values outside the allowlists', () => {
    const { text, toml } = render({
      cache: {
        ...cache,
        channels: ['tok-a', 'tok-b'],
        languages: ['en', 'de'],
        currencies: ['EUR'],
      },
    });
    expect(toml.cache.policy.bypass).toBe(
      [
        "query:vendure-token == ''",
        "(query:vendure-token && !in(query:vendure-token, ['tok-a', 'tok-b']))",
        "(!query:vendure-token && header:vendure-token && !in(header:vendure-token, ['tok-a', 'tok-b']))",
        "(query:languageCode && !in(query:languageCode, ['en', 'de']))",
        "(query:currencyCode && !in(query:currencyCode, ['EUR']))",
      ].join(' || '),
    );
    // The vary values stay the same: an allowlisted value keeps its own partition.
    expect(vary(toml, 'x-vc-language').value).toBe("query:languageCode || '__default'");
    expect(text).toMatchSnapshot();
  });

  it('escapes quotes and backslashes in allowlist values', () => {
    const { toml } = render({ cache: { ...cache, languages: ["it's", 'a\\b'] } });
    expect(toml.cache.policy.bypass).toContain("['it\\'s', 'a\\\\b']");
  });

  it('blocks introspection and sets document limits', () => {
    const { request } = render().toml;
    expect(request.introspection).toBe('blocked');
    expect(request.max_query_depth).toEqual({ client_document: 12, registered_document: 12 });
    expect(request.max_document_bytes).toBe(16384);
    expect(request.max_selections).toBe(1000);
  });

  it('states where the limits come from', () => {
    const { text } = render();
    expect(text).toContain('storefront-remix-starter');
    expect(text).toContain('nextjs-starter-vendure');
  });

  it('withholds the surrogate key header unless debug is on', () => {
    expect(render().toml.response.surrogate_key_header).toBe(false);
    expect(render({ debug: true }).toml.response.surrogate_key_header).toBe(true);
  });

  it('writes versions, the runtime requirement and the schema hash into the header comment', () => {
    const { text } = render();
    const header = text.split('\n').filter((l) => l.startsWith('#'));
    expect(header.join('\n')).toContain('@graphpilot/vendure-plugin 1.2.3');
    expect(header.join('\n')).toContain('Vendure 3.8.2');
    expect(header.join('\n')).toContain(
      '# Needs GraphPilot runtime 1.11.0 or later (@invalidate). An older runtime accepts this\n' +
        '# export but ignores the directive; cart and checkout mutations then purge catalog entries.',
    );
    expect(header).toContain(`# schema-hash: ${'a'.repeat(64)}`);
  });

  it('renders no surrogate_key section', () => {
    expect(render().toml.surrogate_key).toBeUndefined();
  });

  it('throws if a vary rule name equals the channelTokenKey', () => {
    expect(() => render({ channelTokenKey: 'x-vc-channel' })).toThrow(/x-vc-channel/);
    expect(() => render({ channelTokenKey: 'X-VC-Language' })).toThrow(/channelTokenKey/);
  });

  it('throws for a channelTokenKey a policy expression cannot read', () => {
    expect(() => render({ channelTokenKey: 'vendure token' })).toThrow(/channelTokenKey/);
  });
});

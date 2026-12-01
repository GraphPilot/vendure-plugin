import {
  AssetEvent,
  ChannelEvent,
  CollectionEvent,
  CollectionModificationEvent,
  CountryEvent,
  FacetEvent,
  FacetValueEvent,
  Injector,
  ProductChannelEvent,
  ProductEvent,
  ProductOptionEvent,
  ProductOptionGroupEvent,
  ProductVariantChannelEvent,
  ProductVariantEvent,
  RequestContext,
  StockMovementEvent,
  TaxRateEvent,
  ZoneEvent,
} from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { defaultPurgeRules } from '../src/purge/default-purge-rules';
import { entityKey, typeKey, vcKey } from '../src/purge/keys';
import { PurgeBatch, PurgeRule } from '../src/purge/purge-rule';
import { resolveOptions } from '../src/options';

const ctx = {} as RequestContext;
const injector = {} as Injector;

function ruleFor(eventType: unknown): PurgeRule<any> {
  const rule = defaultPurgeRules.find((r) => r.eventType === eventType);
  if (!rule) throw new Error('no rule');
  return rule;
}

async function run(event: object, eventType: unknown) {
  const batches: PurgeBatch[] = await ruleFor(eventType).handler([event as any], { injector });
  const union = (soft: boolean, search?: boolean) =>
    batches
      .filter((b) => b.soft === soft && (search === undefined || b.search === search))
      .flatMap((b) => b.keys)
      .sort();
  return { batches, union };
}

describe('keys', () => {
  it('builds entity, vc and type keys', () => {
    expect(entityKey('Product', 'id', 5)).toBe('Product:id:5');
    expect(vcKey('collection', 3)).toBe('vc:collection:3');
    expect(vcKey('collection-slug', 'shoes')).toBe('vc:collection-slug:shoes');
    expect(vcKey('facet-value', 9)).toBe('vc:facet-value:9');
    expect(vcKey('search')).toBe('vc:search');
    expect(typeKey('Product')).toBe('Product');
  });

  it('percent-encodes vc key values that are not visible ASCII or contain a comma', () => {
    expect(vcKey('collection-slug', '日本')).toBe('vc:collection-slug:%E6%97%A5%E6%9C%AC');
    expect(vcKey('collection-slug', 'a b,c\n')).toBe('vc:collection-slug:a%20b%2Cc%0A');
    expect(vcKey('collection-slug', 'shoes')).toBe('vc:collection-slug:shoes');
    expect(vcKey('facet-value', 9)).toBe('vc:facet-value:9');
  });

  it('CollectionModificationEvent purges a non-Latin slug under the key tagging emits', async () => {
    const { union } = await run(
      new CollectionModificationEvent(ctx, { id: 3, slug: '日本' } as any, [1]),
      CollectionModificationEvent,
    );
    expect(union(true)).toContain('vc:collection-slug:%E6%97%A5%E6%9C%AC');
  });
});

describe('PurgeRule', () => {
  it('defaults bufferTimeMs to undefined and keeps config', () => {
    const handler = () => [];
    const r = new PurgeRule({ eventType: ProductEvent, handler });
    expect(r.eventType).toBe(ProductEvent);
    expect(r.bufferTimeMs).toBeUndefined();
    expect(new PurgeRule({ eventType: ProductEvent, bufferTimeMs: 5, handler }).bufferTimeMs).toBe(
      5,
    );
  });
});

describe('default purge rules', () => {
  it('ProductEvent updated: soft product, search keys, q:products and vc:search', async () => {
    const { union, batches } = await run(
      new ProductEvent(ctx, { id: 5 } as any, 'updated'),
      ProductEvent,
    );
    // A rename can make the product newly match a cached search or product list that has no key
    // for it.
    expect(union(true)).toEqual([
      'Product:id:5',
      'SearchResult:productId:5',
      'q:products',
      'vc:search',
    ]);
    expect(union(false)).toEqual([]);
    expect(batches.find((b) => b.keys.includes('SearchResult:productId:5'))?.search).toBe(true);
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
    expect(batches.find((b) => b.keys.includes('Product:id:5'))?.search).toBe(false);
  });

  it('ProductEvent deleted: same keys, hard', async () => {
    const { union } = await run(new ProductEvent(ctx, { id: 5 } as any, 'deleted'), ProductEvent);
    expect(union(false)).toEqual(['Product:id:5', 'SearchResult:productId:5']);
    expect(union(true)).toEqual([]);
  });

  it('ProductEvent created: q:products and vc:search, soft', async () => {
    const { union, batches } = await run(
      new ProductEvent(ctx, { id: 5 } as any, 'created'),
      ProductEvent,
    );
    expect(union(true)).toEqual(['q:products', 'vc:search']);
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
    expect(batches.find((b) => b.keys.includes('q:products'))?.search).toBe(false);
  });

  it('ProductVariantEvent updated: variant, product, search keys and vc:search', async () => {
    const { union, batches } = await run(
      new ProductVariantEvent(ctx, [{ id: 7, productId: 5 } as any], 'updated'),
      ProductVariantEvent,
    );
    expect(union(true)).toEqual([
      'Product:id:5',
      'ProductVariant:id:7',
      'SearchResult:productId:5',
      'SearchResult:productVariantId:7',
      'vc:search',
    ]);
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
  });

  it('ProductVariantEvent created: variant keys and vc:search, soft', async () => {
    const { union, batches } = await run(
      new ProductVariantEvent(ctx, [{ id: 8, productId: 5 } as any], 'created'),
      ProductVariantEvent,
    );
    expect(union(true)).toContain('vc:search');
    expect(union(false)).toEqual([]);
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
  });

  it('ProductVariantEvent falls back to variant.product.id and skips a missing product', async () => {
    const a = await run(
      new ProductVariantEvent(ctx, [{ id: 7, product: { id: 5 } } as any], 'updated'),
      ProductVariantEvent,
    );
    expect(a.union(true)).toContain('Product:id:5');
    const b = await run(
      new ProductVariantEvent(ctx, [{ id: 7 } as any], 'updated'),
      ProductVariantEvent,
    );
    expect(b.union(true)).toEqual([
      'ProductVariant:id:7',
      'SearchResult:productVariantId:7',
      'vc:search',
    ]);
  });

  it('ProductVariantEvent deleted is hard', async () => {
    const { union } = await run(
      new ProductVariantEvent(ctx, [{ id: 7, productId: 5 } as any], 'deleted'),
      ProductVariantEvent,
    );
    expect(union(true)).toEqual([]);
    expect(union(false)).toHaveLength(4);
  });

  // A product newly assigned to a channel is not in that channel's cached product lists yet, so
  // its own keys cannot reach them (Codex review, 2026-12-01).
  it('ProductChannelEvent: product keys and vc:search hard, q:products soft', async () => {
    const { union } = await run(
      new ProductChannelEvent(ctx, { id: 5 } as any, 2, 'assigned'),
      ProductChannelEvent,
    );
    expect(union(false)).toEqual(['Product:id:5', 'SearchResult:productId:5', 'vc:search']);
    expect(union(true)).toEqual(['q:products']);
  });

  it('ProductVariantChannelEvent: variant keys and vc:search, hard', async () => {
    const { union } = await run(
      new ProductVariantChannelEvent(ctx, { id: 7, productId: 5 } as any, 2, 'removed'),
      ProductVariantChannelEvent,
    );
    expect(union(false)).toEqual([
      'Product:id:5',
      'ProductVariant:id:7',
      'SearchResult:productId:5',
      'SearchResult:productVariantId:7',
      'vc:search',
    ]);
  });

  it('StockMovementEvent: variant keys per movement, deduplicated, soft', async () => {
    const m = (id: number) => ({ productVariant: { id } }) as any;
    const { union } = await run(
      new StockMovementEvent(ctx, [m(7), m(7), m(8)]),
      StockMovementEvent,
    );
    expect(union(true)).toEqual([
      'ProductVariant:id:7',
      'ProductVariant:id:8',
      'SearchResult:productVariantId:7',
      'SearchResult:productVariantId:8',
    ]);
  });

  it('CollectionModificationEvent: soft, no delayed re-purge', async () => {
    const { union, batches } = await run(
      new CollectionModificationEvent(ctx, { id: 3, slug: 'shoes' } as any, [1]),
      CollectionModificationEvent,
    );
    expect(union(true)).toEqual(['Collection:id:3', 'vc:collection-slug:shoes', 'vc:collection:3']);
    expect(batches.every((b) => b.search === false)).toBe(true);
  });

  it('CollectionEvent: Collection key, hard on delete, search keys flagged', async () => {
    const upd = await run(new CollectionEvent(ctx, { id: 3 } as any, 'updated'), CollectionEvent);
    expect(upd.union(true)).toEqual(['Collection:id:3']);
    const del = await run(new CollectionEvent(ctx, { id: 3 } as any, 'deleted'), CollectionEvent);
    expect(del.union(false)).toEqual(['Collection:id:3']);
  });

  it('FacetValueEvent: facet value keys, vc key flagged search', async () => {
    const { union, batches } = await run(
      new FacetValueEvent(ctx, { id: 9, facetId: 4 } as any, 'updated'),
      FacetValueEvent,
    );
    expect(union(true)).toEqual(['Facet:id:4', 'FacetValue:id:9', 'vc:facet-value:9']);
    expect(batches.find((b) => b.keys.includes('vc:facet-value:9'))?.search).toBe(true);
    expect(batches.find((b) => b.keys.includes('FacetValue:id:9'))?.search).toBe(false);
  });

  it('FacetEvent: facet key plus loaded values', async () => {
    const { union } = await run(
      new FacetEvent(ctx, { id: 4, values: [{ id: 9 }, { id: 10 }] } as any, 'updated'),
      FacetEvent,
    );
    expect(union(true)).toEqual([
      'Facet:id:4',
      'FacetValue:id:10',
      'FacetValue:id:9',
      'vc:facet-value:10',
      'vc:facet-value:9',
    ]);
    const bare = await run(new FacetEvent(ctx, { id: 4 } as any, 'updated'), FacetEvent);
    expect(bare.union(true)).toEqual(['Facet:id:4']);
  });

  it('AssetEvent: Asset key, soft', async () => {
    const { union } = await run(new AssetEvent(ctx, { id: 11 } as any, 'updated'), AssetEvent);
    expect(union(true)).toEqual(['Asset:id:11']);
  });

  it.each([
    ['TaxRateEvent', TaxRateEvent],
    ['ZoneEvent', ZoneEvent],
  ])('%s: type keys, hard', async (_n, Ctor) => {
    const { union, batches } = await run(new (Ctor as any)(ctx, { id: 1 }, 'updated'), Ctor);
    expect(union(false)).toEqual(['Product', 'ProductVariant', 'SearchResponse']);
    expect(union(true)).toEqual([]);
    expect(batches.every((b) => b.search === false)).toBe(true);
  });

  it('ChannelEvent: type keys including Channel, hard', async () => {
    const { union, batches } = await run(
      new ChannelEvent(ctx, { id: 1 } as any, 'updated'),
      ChannelEvent,
    );
    expect(union(false)).toEqual(['Channel', 'Product', 'ProductVariant', 'SearchResponse']);
    expect(union(true)).toEqual([]);
    expect(batches.every((b) => b.search === false)).toBe(true);
  });

  it('CountryEvent: Country type and entity keys, hard on delete', async () => {
    const upd = await run(new CountryEvent(ctx, { id: 2 } as any, 'updated'), CountryEvent);
    expect(upd.union(true)).toEqual(['Country', 'Country:id:2']);
    expect(upd.union(false)).toEqual([]);
    const del = await run(new CountryEvent(ctx, { id: 2 } as any, 'deleted'), CountryEvent);
    expect(del.union(false)).toEqual(['Country', 'Country:id:2']);
  });

  it.each([
    ['ProductOptionEvent', ProductOptionEvent, 'ProductOption'],
    ['ProductOptionGroupEvent', ProductOptionGroupEvent, 'ProductOptionGroup'],
  ])('%s: entity key, soft, hard on delete', async (_n, Ctor, type) => {
    const upd = await run(new (Ctor as any)(ctx, { id: 6 }, 'updated'), Ctor);
    expect(upd.union(true)).toEqual([`${type}:id:6`]);
    expect(upd.batches.every((b) => b.search === false)).toBe(true);
    const del = await run(new (Ctor as any)(ctx, { id: 6 }, 'deleted'), Ctor);
    expect(del.union(false)).toEqual([`${type}:id:6`]);
    expect(del.union(true)).toEqual([]);
  });

  it('CollectionEvent created: also q:collections', async () => {
    const { union } = await run(
      new CollectionEvent(ctx, { id: 3 } as any, 'created'),
      CollectionEvent,
    );
    expect(union(true)).toEqual(['Collection:id:3', 'q:collections']);
  });

  it('FacetEvent created: also q:facets', async () => {
    const { union } = await run(new FacetEvent(ctx, { id: 4 } as any, 'created'), FacetEvent);
    expect(union(true)).toEqual(['Facet:id:4', 'q:facets']);
  });

  it('every spec event class has a rule', () => {
    expect(defaultPurgeRules).toHaveLength(16);
  });
});

describe('grouped search results (groupByProduct)', () => {
  it('ProductVariantEvent also purges SearchResult:productId, flagged search', async () => {
    const { union, batches } = await run(
      new ProductVariantEvent(ctx, [{ id: 7, productId: 5 } as any], 'updated'),
      ProductVariantEvent,
    );
    expect(union(true, true)).toEqual([
      'SearchResult:productId:5',
      'SearchResult:productVariantId:7',
      'vc:search',
    ]);
    expect(batches.find((b) => b.keys.includes('SearchResult:productId:5'))?.search).toBe(true);
  });

  it('ProductVariantChannelEvent also purges SearchResult:productId', async () => {
    const { union } = await run(
      new ProductVariantChannelEvent(ctx, { id: 7, productId: 5 } as any, 2, 'removed'),
      ProductVariantChannelEvent,
    );
    expect(union(false, true)).toContain('SearchResult:productId:5');
  });

  it('StockMovementEvent also purges SearchResult:productId when the product is known', async () => {
    const { union } = await run(
      new StockMovementEvent(ctx, [
        { productVariant: { id: 7, productId: 5 } } as any,
        { productVariant: { id: 8, product: { id: 6 } } } as any,
        { productVariant: { id: 9 } } as any,
      ]),
      StockMovementEvent,
    );
    expect(union(true, true)).toEqual([
      'SearchResult:productId:5',
      'SearchResult:productId:6',
      'SearchResult:productVariantId:7',
      'SearchResult:productVariantId:8',
      'SearchResult:productVariantId:9',
    ]);
  });

  it('a variant without a known product purges no SearchResult:productId', async () => {
    const { union } = await run(
      new ProductVariantEvent(ctx, [{ id: 7 } as any], 'updated'),
      ProductVariantEvent,
    );
    expect(union(true).some((k) => k.startsWith('SearchResult:productId'))).toBe(false);
  });
});

describe('enabled changes', () => {
  it('ProductEvent updated with input.enabled also purges q:products and vc:search', async () => {
    const { union, batches } = await run(
      new ProductEvent(ctx, { id: 5 } as any, 'updated', { id: 5, enabled: false }),
      ProductEvent,
    );
    expect(union(true)).toEqual([
      'Product:id:5',
      'SearchResult:productId:5',
      'q:products',
      'vc:search',
    ]);
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
  });

  // A rename can make a product match a cached `products(options: { filter })` list it is not
  // in yet, and any update can change a list's order (Codex review, 2026-12-01).
  it('ProductEvent updated without input.enabled also purges q:products and vc:search', async () => {
    const { union } = await run(
      new ProductEvent(ctx, { id: 5 } as any, 'updated', { id: 5, name: 'Laptop Pro' } as any),
      ProductEvent,
    );
    expect(union(true)).toEqual([
      'Product:id:5',
      'SearchResult:productId:5',
      'q:products',
      'vc:search',
    ]);
  });

  it('ProductVariantEvent updated with input.enabled also purges q:products and vc:search', async () => {
    const { union, batches } = await run(
      new ProductVariantEvent(ctx, [{ id: 7, productId: 5 } as any], 'updated', [
        { id: 7, enabled: true },
      ]),
      ProductVariantEvent,
    );
    expect(union(true)).toContain('q:products');
    expect(union(true, true)).toContain('vc:search');
    expect(batches.find((b) => b.keys.includes('vc:search'))?.search).toBe(true);
    const plain = await run(
      new ProductVariantEvent(ctx, [{ id: 7, productId: 5 } as any], 'updated', [{ id: 7 }]),
      ProductVariantEvent,
    );
    expect(plain.union(true)).not.toContain('q:products');
    expect(plain.union(true, true)).toContain('vc:search');
  });
});

describe('options purgeRules', () => {
  it('defaults to the default purge rules', () => {
    expect(resolveOptions({}).purgeRules).toBe(defaultPurgeRules);
  });
});

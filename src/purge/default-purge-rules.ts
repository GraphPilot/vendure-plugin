import {
  AssetEvent,
  ChannelEvent,
  CollectionEvent,
  CollectionModificationEvent,
  CountryEvent,
  FacetEvent,
  FacetValueEvent,
  ProductChannelEvent,
  ProductEvent,
  ProductOptionEvent,
  ProductOptionGroupEvent,
  ProductVariantChannelEvent,
  ProductVariantEvent,
  StockMovementEvent,
  TaxRateEvent,
  ZoneEvent,
} from '@vendure/core';
import type { ID, Type, VendureEvent } from '@vendure/core';
import { entityKey, typeKey, vcKey } from './keys';
import { PurgeBatch, PurgeRule } from './purge-rule';

interface Idish {
  id: ID;
}

/** Accumulates keys per (soft, search) combination, deduplicated. */
class BatchBuilder {
  private readonly sets = new Map<string, { soft: boolean; search: boolean; keys: Set<string> }>();

  add(soft: boolean, keys: string[], search = false): this {
    const id = `${soft}:${search}`;
    let entry = this.sets.get(id);
    if (!entry) {
      entry = { soft, search, keys: new Set() };
      this.sets.set(id, entry);
    }
    keys.forEach((k) => entry.keys.add(k));
    return this;
  }

  build(): PurgeBatch[] {
    return [...this.sets.values()]
      .filter((e) => e.keys.size > 0)
      .map((e) => ({ keys: [...e.keys], soft: e.soft, search: e.search }));
  }
}

const productKeys = (b: BatchBuilder, soft: boolean, id: ID) =>
  b
    .add(soft, [entityKey('Product', 'id', id)])
    .add(soft, [entityKey('SearchResult', 'productId', id)], true);

type VariantLike = { id: ID; productId?: ID; product?: Idish };

const productIdOf = (v: VariantLike): ID | undefined => v.productId ?? v.product?.id;

/**
 * Search keys of a variant. With `groupByProduct: true` a search result is tagged with its
 * product, not its variants, so the product's `SearchResult:productId` key is purged as well.
 */
const variantSearchKeys = (b: BatchBuilder, soft: boolean, v: VariantLike) => {
  const productId = productIdOf(v);
  b.add(
    soft,
    [
      entityKey('SearchResult', 'productVariantId', v.id),
      ...(productId !== undefined ? [entityKey('SearchResult', 'productId', productId)] : []),
    ],
    true,
  );
};

const variantKeys = (b: BatchBuilder, soft: boolean, v: VariantLike) => {
  b.add(soft, [entityKey('ProductVariant', 'id', v.id)]);
  variantSearchKeys(b, soft, v);
  const productId = productIdOf(v);
  if (productId !== undefined) b.add(soft, [entityKey('Product', 'id', productId)]);
};

/** Whether an update input switches `enabled`, which adds or removes items from lists. */
const setsEnabled = (input: unknown): boolean =>
  (Array.isArray(input) ? input : [input]).some(
    (i) =>
      typeof i === 'object' && i !== null && (i as { enabled?: unknown }).enabled !== undefined,
  );

/**
 * Every cached search, soft. A search result is tagged only with the items it contains, so a
 * renamed product or a new variant that now matches a cached search has no key in it.
 */
const allSearchKeys = (b: BatchBuilder) => b.add(true, [vcKey('search')], true);

/** Product lists and every search can gain or lose an item. */
const listKeys = (b: BatchBuilder) => allSearchKeys(b.add(true, ['q:products']));

const facetValueKeys = (b: BatchBuilder, soft: boolean, id: ID) =>
  b.add(soft, [entityKey('FacetValue', 'id', id)]).add(soft, [vcKey('facet-value', id)], true);

const typeKeys = [typeKey('Product'), typeKey('ProductVariant'), typeKey('SearchResponse')];

/** One soft (hard on delete) entity key per event, for entities without dependent keys. */
const entityRule = (eventType: Type<VendureEvent>, type: string) =>
  new PurgeRule<VendureEvent & { type: string; entity: Idish }>({
    eventType: eventType as Type<VendureEvent & { type: string; entity: Idish }>,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) b.add(e.type !== 'deleted', [entityKey(type, 'id', e.entity.id)]);
      return b.build();
    },
  });

export const defaultPurgeRules: PurgeRule<any>[] = [
  new PurgeRule({
    eventType: ProductEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        if (e.type === 'created') {
          listKeys(b);
        } else {
          productKeys(b, e.type !== 'deleted', e.product.id);
          // Any update can move the product into a filtered `products` list it is not in yet
          // (a rename matching a cached name filter) or reorder a list, and such a list does not
          // carry the product's key, so every list is soft-purged.
          if (e.type === 'updated') listKeys(b);
        }
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: ProductVariantEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        for (const v of e.variants) variantKeys(b, e.type !== 'deleted', v);
        if (e.type === 'created' || e.type === 'updated') allSearchKeys(b);
        if (e.type === 'updated' && setsEnabled(e.input)) listKeys(b);
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: ProductChannelEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) productKeys(b, false, e.product.id);
      // The channel's cached product lists do not carry the key of a product newly assigned to
      // it, so they are soft-purged too.
      return b
        .add(false, [vcKey('search')], true)
        .add(true, ['q:products'])
        .build();
    },
  }),
  new PurgeRule({
    eventType: ProductVariantChannelEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) variantKeys(b, false, e.productVariant);
      return b.add(false, [vcKey('search')], true).build();
    },
  }),
  new PurgeRule({
    eventType: StockMovementEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        for (const m of e.stockMovements) {
          if (!m.productVariant) continue;
          b.add(true, [entityKey('ProductVariant', 'id', m.productVariant.id)]);
          variantSearchKeys(b, true, m.productVariant);
        }
      }
      return b.build();
    },
  }),
  new PurgeRule({
    // Fires after the collection filter job, so the search flag stays false.
    eventType: CollectionModificationEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        const c = e.collection;
        const slugs = new Set<string>();
        if (c.slug) slugs.add(c.slug);
        for (const t of c.translations ?? []) if (t.slug) slugs.add(t.slug);
        b.add(true, [vcKey('collection', c.id), entityKey('Collection', 'id', c.id)]);
        b.add(
          true,
          [...slugs].map((s) => vcKey('collection-slug', s)),
        );
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: CollectionEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        b.add(e.type !== 'deleted', [entityKey('Collection', 'id', e.entity.id)]);
        if (e.type === 'created') b.add(true, ['q:collections']);
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: FacetEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        const soft = e.type !== 'deleted';
        // FacetValue keys are only emitted when facet.values is loaded on the event entity.
        b.add(soft, [entityKey('Facet', 'id', e.entity.id)]);
        for (const v of e.entity.values ?? []) facetValueKeys(b, soft, v.id);
        if (e.type === 'created') b.add(true, ['q:facets']);
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: FacetValueEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        const soft = e.type !== 'deleted';
        facetValueKeys(b, soft, e.entity.id);
        const facetId = e.entity.facetId ?? e.entity.facet?.id;
        if (facetId !== undefined) b.add(soft, [entityKey('Facet', 'id', facetId)]);
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: AssetEvent,
    handler: (events) =>
      new BatchBuilder()
        .add(
          true,
          events.map((e) => entityKey('Asset', 'id', e.asset.id)),
        )
        .build(),
  }),
  ...([TaxRateEvent, ZoneEvent] as Type<VendureEvent>[]).map(
    (eventType) =>
      new PurgeRule({
        eventType,
        handler: () => new BatchBuilder().add(false, typeKeys).build(),
      }),
  ),
  new PurgeRule({
    eventType: ChannelEvent,
    handler: () => new BatchBuilder().add(false, [...typeKeys, typeKey('Channel')]).build(),
  }),
  new PurgeRule({
    eventType: CountryEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        b.add(e.type !== 'deleted', [typeKey('Country'), entityKey('Country', 'id', e.entity.id)]);
      }
      return b.build();
    },
  }),
  entityRule(ProductOptionEvent, 'ProductOption'),
  entityRule(ProductOptionGroupEvent, 'ProductOptionGroup'),
];

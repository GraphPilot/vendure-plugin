import {
  AssetEvent,
  ChannelEvent,
  CollectionEvent,
  CollectionModificationEvent,
  FacetEvent,
  FacetValueEvent,
  ProductChannelEvent,
  ProductEvent,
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

const variantKeys = (
  b: BatchBuilder,
  soft: boolean,
  v: { id: ID; productId?: ID; product?: Idish },
) => {
  b.add(soft, [entityKey('ProductVariant', 'id', v.id)]).add(
    soft,
    [entityKey('SearchResult', 'productVariantId', v.id)],
    true,
  );
  const productId = v.productId ?? v.product?.id;
  if (productId !== undefined) b.add(soft, [entityKey('Product', 'id', productId)]);
};

const facetValueKeys = (b: BatchBuilder, soft: boolean, id: ID) =>
  b.add(soft, [entityKey('FacetValue', 'id', id)]).add(soft, [vcKey('facet-value', id)], true);

const typeKeys = [typeKey('Product'), typeKey('ProductVariant'), typeKey('SearchResponse')];

export const defaultPurgeRules: PurgeRule<any>[] = [
  new PurgeRule({
    eventType: ProductEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) {
        if (e.type === 'created') {
          b.add(true, ['q:products']).add(true, [vcKey('search')], true);
        } else {
          productKeys(b, e.type !== 'deleted', e.product.id);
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
      }
      return b.build();
    },
  }),
  new PurgeRule({
    eventType: ProductChannelEvent,
    handler: (events) => {
      const b = new BatchBuilder();
      for (const e of events) productKeys(b, false, e.product.id);
      return b.add(false, [vcKey('search')], true).build();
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
          b.add(true, [entityKey('ProductVariant', 'id', m.productVariant.id)]).add(
            true,
            [entityKey('SearchResult', 'productVariantId', m.productVariant.id)],
            true,
          );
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
  ...([TaxRateEvent, ChannelEvent, ZoneEvent] as Type<VendureEvent>[]).map(
    (eventType) =>
      new PurgeRule({
        eventType,
        handler: () => new BatchBuilder().add(false, typeKeys).build(),
      }),
  ),
];

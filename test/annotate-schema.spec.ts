import {
  AddressBasedTaxZoneStrategy,
  defaultConfig,
  PluginCommonModule,
  VendurePlugin,
  type Channel,
  type PriceCalculationResult,
  type ProductVariantPriceCalculationArgs,
  type ProductVariantPriceCalculationStrategy,
  type RequestContext,
  type TaxZoneStrategy,
  type VendureConfig,
  type Zone,
} from '@vendure/core';
import { testConfig } from '@vendure/testing';
import {
  buildSchema,
  isInterfaceType,
  isObjectType,
  valueFromASTUntyped,
  type ConstDirectiveNode,
  type GraphQLSchema,
} from 'graphql';
import gql from 'graphql-tag';
import { beforeAll, describe, expect, it } from 'vitest';
import { annotateSchema } from '../src/export/annotate-schema';
import { CATALOG_ROOT_FIELDS, CATALOG_TYPES } from '../src/export/catalog-map';
import { detectVendureFacts } from '../src/export/vendure-facts';
import type { CacheOptions } from '../src/options';
import { buildShopSchemas, type ShopSchemas } from './helpers/shop-schema';

@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
  shopApiExtensions: {
    schema: gql`
      extend type Product {
        testPluginExtra: String
      }
      extend type Query {
        testPluginField: String
        testPluginProducts: [Product!]!
      }
      extend type Mutation {
        testPluginMutation: Boolean
      }
    `,
    resolvers: [],
  },
})
class TestShopExtensionPlugin {}

class CustomTaxZoneStrategy implements TaxZoneStrategy {
  determineTaxZone(_ctx: RequestContext, _zones: Zone[], channel: Channel): Zone {
    return channel.defaultTaxZone;
  }
}

class CustomPriceStrategy implements ProductVariantPriceCalculationStrategy {
  async calculate(args: ProductVariantPriceCalculationArgs): Promise<PriceCalculationResult> {
    return { price: args.inputPrice, priceIncludesTax: false };
  }
}

// Not exported by @vendure/core.
const DefaultPriceStrategy = defaultConfig.catalogOptions.productVariantPriceCalculationStrategy
  .constructor as new () => ProductVariantPriceCalculationStrategy;

const cache: Required<CacheOptions> = {
  defaults: { maxAge: 3600, swr: 86400 },
  overrides: {},
  release: [],
  channels: [],
  languages: [],
  currencies: [],
  allowCustomPricing: false,
};
const noFacts = { customTaxZoneStrategy: false, customPriceStrategy: false };

const pluginConfig: Partial<VendureConfig> = {
  ...testConfig,
  customFields: {
    Product: [
      { name: 'material', type: 'string', public: true },
      { name: 'label', type: 'localeString', public: true },
    ],
  },
  plugins: [TestShopExtensionPlugin],
};

type Args = Record<string, unknown>;

function directives(schema: GraphQLSchema, coordinate: string): readonly ConstDirectiveNode[] {
  const [typeName, fieldName] = coordinate.split('.');
  const type = schema.getType(typeName);
  if (!type) throw new Error(`no type ${typeName}`);
  if (fieldName === undefined) return type.astNode?.directives ?? [];
  if (!isObjectType(type) && !isInterfaceType(type)) throw new Error(`${typeName} has no fields`);
  const field = type.getFields()[fieldName];
  if (!field) throw new Error(`no field ${coordinate}`);
  return field.astNode?.directives ?? [];
}

function argsOf(directive: ConstDirectiveNode): Args {
  return Object.fromEntries(
    (directive.arguments ?? []).map((a) => [a.name.value, valueFromASTUntyped(a.value)]),
  );
}

function cacheHint(schema: GraphQLSchema, coordinate: string): Args | undefined {
  const d = directives(schema, coordinate).find((x) => x.name.value === 'cacheControl');
  return d ? argsOf(d) : undefined;
}

/** Every applied directive in the output, one line each, for a compact snapshot. */
function annotationSummary(schema: GraphQLSchema): string[] {
  const lines: string[] = [];
  const fmt = (d: ConstDirectiveNode) =>
    `@${d.name.value}(${Object.entries(argsOf(d))
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(', ')})`;
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__')) continue;
    for (const d of type.astNode?.directives ?? []) lines.push(`${type.name} ${fmt(d)}`);
    if (isObjectType(type) || isInterfaceType(type)) {
      for (const field of Object.values(type.getFields())) {
        for (const d of field.astNode?.directives ?? []) {
          if (d.name.value === 'deprecated') continue;
          lines.push(`${type.name}.${field.name} ${fmt(d)}`);
        }
      }
    }
  }
  return lines.sort();
}

describe('annotateSchema on the plain Vendure Shop API', () => {
  let schemas: ShopSchemas;
  let out: ReturnType<typeof annotateSchema>;
  let annotated: GraphQLSchema;

  beforeAll(async () => {
    schemas = await buildShopSchemas({ ...testConfig, plugins: [] });
    out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    annotated = buildSchema(out.sdl);
  });

  it('prepends the GraphPilot directive definitions', () => {
    expect(out.sdl).toContain('directive @cacheControl(');
    expect(out.sdl).toContain('enum CacheControlScope');
    expect(out.sdl).toMatch(/directive @surrogateKey\([\s\S]*\) repeatable on/);
    const def = annotated.getDirective('cacheControl');
    expect(def?.args.map((a) => a.name)).toEqual(['maxAge', 'scope', 'inheritMaxAge', 'swr']);
    // No default on maxAge: unannotated root and composite fields stay at 0.
    expect(def?.args[0].defaultValue).toBeUndefined();
  });

  it('caches every catalog type and catalog root field for maxAge 3600, swr 86400', () => {
    for (const type of CATALOG_TYPES) {
      expect(cacheHint(annotated, type), type).toEqual({ maxAge: 3600, swr: 86400 });
    }
    for (const field of CATALOG_ROOT_FIELDS) {
      expect(cacheHint(annotated, `Query.${field}`), field).toEqual({ maxAge: 3600, swr: 86400 });
    }
    expect(CATALOG_TYPES).toEqual(
      expect.arrayContaining([
        'Product',
        'ProductVariant',
        'Collection',
        'Facet',
        'FacetValue',
        'Asset',
        'SearchResponse',
        'SearchResult',
        'ProductOption',
        'ProductOptionGroup',
        'Channel',
        'Country',
      ]),
    );
    expect([...CATALOG_ROOT_FIELDS].sort()).toEqual(
      [
        'activeChannel',
        'availableCountries',
        'collection',
        'collections',
        'facet',
        'facets',
        'product',
        'products',
        'search',
      ].sort(),
    );
  });

  it('keys SearchResult by productVariantId and by productId, one directive each', () => {
    const keys = directives(annotated, 'SearchResult')
      .filter((d) => d.name.value === 'surrogateKey')
      .map(argsOf);
    expect(keys).toEqual([{ of: 'productVariantId' }, { of: 'productId' }]);
  });

  // Vendure declares `Collection.parentId: ID!` but answers null for the root collection, which
  // the Shop API returns as `parent` of a top-level collection. GraphPilot injects every `ID`
  // field it keys automatically, so without this the injected field fails as a GraphQL error and
  // every response selecting `parent` is left uncached.
  it('switches off the automatic key on Collection.parentId', () => {
    const keys = directives(annotated, 'Collection.parentId')
      .filter((d) => d.name.value === 'surrogateKey')
      .map(argsOf);
    expect(keys).toEqual([{ ignore: true }]);
  });

  it('gives customer, order and session root fields maxAge 0 and leaves their types unannotated', () => {
    for (const field of [
      'activeOrder',
      'activeCustomer',
      'me',
      'orderByCode',
      'order',
      'eligibleShippingMethods',
      'eligiblePaymentMethods',
      'nextOrderStates',
    ]) {
      expect(cacheHint(annotated, `Query.${field}`), field).toEqual({ maxAge: 0 });
    }
    for (const type of ['Order', 'Customer', 'CurrentUser', 'OrderLine']) {
      expect(cacheHint(annotated, type), type).toBeUndefined();
    }
    expect(out.report.uncached.map((u) => u.coordinate)).not.toContain('Query.activeOrder');
  });

  it('lets nested non-catalog types inherit, so catalog queries stay cacheable', () => {
    expect(cacheHint(annotated, 'Product.translations')).toEqual({ inheritMaxAge: true });
    expect(cacheHint(annotated, 'SearchResult.priceWithTax')).toEqual({ inheritMaxAge: true });
    expect(cacheHint(annotated, 'SearchResponse.facetValues')).toEqual({ inheritMaxAge: true });
    // Fields returning catalog types use the type hint.
    expect(cacheHint(annotated, 'Product.variants')).toBeUndefined();
    // A path into a customer, or a page of customers, stays at the default of 0.
    expect(cacheHint(annotated, 'CustomerList.items')).toBeUndefined();
    expect(cacheHint(annotated, 'CustomerGroup.customers')).toBeUndefined();
    expect(cacheHint(annotated, 'TaxRate.customerGroup')).toEqual({ inheritMaxAge: true });
  });

  it('gives every root query field outside the catalog map maxAge 0', () => {
    const catalogRoots = new Set<string>(CATALOG_ROOT_FIELDS);
    const query = annotated.getQueryType();
    for (const name of Object.keys(query?.getFields() ?? {})) {
      if (catalogRoots.has(name)) continue;
      expect(cacheHint(annotated, `Query.${name}`), name).toEqual({ maxAge: 0 });
    }
    const o = annotateSchema(
      schemas.schema,
      { ...cache, overrides: { 'Query.activeShippingMethods': { maxAge: 60 } } },
      noFacts,
      schemas.coreSchema,
    );
    expect(cacheHint(buildSchema(o.sdl), 'Query.activeShippingMethods')).toEqual({ maxAge: 60 });
  });

  it('reports unknown root query fields as not-in-catalog-map', () => {
    expect(out.report.uncached).toEqual(
      expect.arrayContaining([
        { coordinate: 'Query.activePaymentMethods', reason: 'not-in-catalog-map' },
        { coordinate: 'Query.activeShippingMethods', reason: 'not-in-catalog-map' },
      ]),
    );
  });

  it('writes no cache hint on mutations', () => {
    expect(
      annotationSummary(annotated).filter(
        (l) => l.startsWith('Mutation.') && l.includes('@cacheControl'),
      ),
    ).toEqual([]);
  });

  it('matches the annotation and report snapshot', () => {
    expect(annotationSummary(annotated)).toMatchSnapshot();
    expect(out.report).toMatchSnapshot();
  });

  it('applies a field override', () => {
    const o = annotateSchema(
      schemas.schema,
      { ...cache, overrides: { 'ProductVariant.stockLevel': { maxAge: 300 } } },
      noFacts,
      schemas.coreSchema,
    );
    expect(cacheHint(buildSchema(o.sdl), 'ProductVariant.stockLevel')).toEqual({ maxAge: 300 });
  });

  it('applies a type override and warns about an unknown coordinate', () => {
    const o = annotateSchema(
      schemas.schema,
      { ...cache, overrides: { Product: { maxAge: 60, swr: 120 }, 'Nope.field': { maxAge: 1 } } },
      noFacts,
      schemas.coreSchema,
    );
    expect(cacheHint(buildSchema(o.sdl), 'Product')).toEqual({ maxAge: 60, swr: 120 });
    expect(o.report.warnings.join('\n')).toContain('Nope.field');
  });

  it('switches automatic invalidation off on every core mutation', () => {
    expect(out.sdl).toContain('directive @invalidate(automatic: Boolean) on FIELD_DEFINITION');
    const mutation = annotated.getMutationType();
    const fields = Object.keys(mutation?.getFields() ?? {});
    expect(fields).toContain('addItemToOrder');
    for (const field of fields) {
      const d = directives(annotated, `Mutation.${field}`).find(
        (x) => x.name.value === 'invalidate',
      );
      expect(d && argsOf(d), field).toEqual({ automatic: false });
    }
    expect(out.report.mutationsWithAutomaticInvalidation).toEqual([]);
    expect('ignoredFields' in out).toBe(false);
  });

  it('writes @invalidate only on the mutation type', () => {
    const lines = annotationSummary(annotated).filter((l) => l.includes('@invalidate'));
    expect(lines.every((l) => l.startsWith('Mutation.'))).toBe(true);
  });
});

describe('price guard', () => {
  let schemas: ShopSchemas;
  const priceFields = [
    'ProductVariant.price',
    'ProductVariant.priceWithTax',
    'ProductVariant.taxRateApplied',
    'SearchResult.price',
    'SearchResult.priceWithTax',
  ];

  beforeAll(async () => {
    schemas = await buildShopSchemas({ ...testConfig, plugins: [] });
  });

  it('leaves prices cacheable with the default strategies', () => {
    const out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    const annotated = buildSchema(out.sdl);
    expect(cacheHint(annotated, 'ProductVariant.price')).toBeUndefined();
    expect(out.report.uncached.filter((u) => u.reason === 'price-guard')).toEqual([]);
  });

  for (const facts of [
    { customTaxZoneStrategy: true, customPriceStrategy: false },
    { customTaxZoneStrategy: false, customPriceStrategy: true },
  ]) {
    it(`marks price fields uncached with ${JSON.stringify(facts)}`, () => {
      const out = annotateSchema(schemas.schema, cache, facts, schemas.coreSchema);
      const annotated = buildSchema(out.sdl);
      for (const coord of priceFields) {
        expect(cacheHint(annotated, coord), coord).toEqual({ maxAge: 0 });
      }
      expect(out.report.uncached.filter((u) => u.reason === 'price-guard')).toEqual(
        priceFields.map((coordinate) => ({ coordinate, reason: 'price-guard' })),
      );
      expect(out.report.warnings.join('\n')).toMatch(/price/i);
      // The TaxRate subtree is reached only through the guarded field.
      expect(cacheHint(annotated, 'TaxRate.zone')).toBeUndefined();
    });
  }

  it('keeps prices cacheable with allowCustomPricing', () => {
    const out = annotateSchema(
      schemas.schema,
      { ...cache, allowCustomPricing: true },
      { customTaxZoneStrategy: true, customPriceStrategy: false },
      schemas.coreSchema,
    );
    const annotated = buildSchema(out.sdl);
    expect(cacheHint(annotated, 'ProductVariant.price')).toBeUndefined();
    expect(cacheHint(annotated, 'SearchResult.priceWithTax')).toEqual({ inheritMaxAge: true });
    expect(out.report.uncached.filter((u) => u.reason === 'price-guard')).toEqual([]);
  });
});

describe('custom fields and plugin fields', () => {
  let schemas: ShopSchemas;

  beforeAll(async () => {
    schemas = await buildShopSchemas(pluginConfig);
  });

  it('leaves an unreleased custom field uncached and reports it', () => {
    const out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    const annotated = buildSchema(out.sdl);
    expect(cacheHint(annotated, 'ProductCustomFields.material')).toEqual({ maxAge: 0 });
    expect(cacheHint(annotated, 'Product.customFields')).toEqual({ inheritMaxAge: true });
    expect(out.report.uncached).toContainEqual({
      coordinate: 'Product.customFields.material',
      reason: 'custom-field',
    });
    expect(out.report.released).toEqual([]);
  });

  it('lets a released custom field inherit from its parent', () => {
    const out = annotateSchema(
      schemas.schema,
      { ...cache, release: ['Product.customFields.material'] },
      noFacts,
      schemas.coreSchema,
    );
    const annotated = buildSchema(out.sdl);
    expect(cacheHint(annotated, 'ProductCustomFields.material')).toBeUndefined();
    expect(out.report.uncached.map((u) => u.coordinate)).not.toContain(
      'Product.customFields.material',
    );
    expect(out.report.released).toEqual(['Product.customFields.material']);
  });

  it('leaves a field added by another plugin uncached as plugin-field', () => {
    const out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    const annotated = buildSchema(out.sdl);
    expect(cacheHint(annotated, 'Product.testPluginExtra')).toEqual({ maxAge: 0 });
    expect(cacheHint(annotated, 'Query.testPluginField')).toEqual({ maxAge: 0 });
    expect(out.report.uncached).toEqual(
      expect.arrayContaining([
        { coordinate: 'Product.testPluginExtra', reason: 'plugin-field' },
        { coordinate: 'Query.testPluginField', reason: 'plugin-field' },
      ]),
    );
  });

  it('gives a plugin root field returning a catalog type maxAge 0, so it does not inherit', () => {
    const out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    const annotated = buildSchema(out.sdl);
    // Without an explicit 0 the edge would use Product's public 3600 s for this field.
    expect(cacheHint(annotated, 'Query.testPluginProducts')).toEqual({ maxAge: 0 });
    expect(out.report.uncached).toContainEqual({
      coordinate: 'Query.testPluginProducts',
      reason: 'plugin-field',
    });
  });

  it('caches a plugin root field returning a catalog type with an override', () => {
    const out = annotateSchema(
      schemas.schema,
      { ...cache, overrides: { 'Query.testPluginProducts': { maxAge: 120, swr: 60 } } },
      noFacts,
      schemas.coreSchema,
    );
    expect(cacheHint(buildSchema(out.sdl), 'Query.testPluginProducts')).toEqual({
      maxAge: 120,
      swr: 60,
    });
    expect(out.report.uncached.map((u) => u.coordinate)).not.toContain('Query.testPluginProducts');
  });

  it('lets a released plugin field inherit', () => {
    const out = annotateSchema(
      schemas.schema,
      { ...cache, release: ['Product.testPluginExtra', 'Nope.nothing'] },
      noFacts,
      schemas.coreSchema,
    );
    expect(cacheHint(buildSchema(out.sdl), 'Product.testPluginExtra')).toBeUndefined();
    expect(out.report.released).toEqual(['Product.testPluginExtra']);
    expect(out.report.warnings.join('\n')).toContain('Nope.nothing');
  });

  it('leaves a plugin mutation with automatic invalidation and reports it', () => {
    const out = annotateSchema(schemas.schema, cache, noFacts, schemas.coreSchema);
    const annotated = buildSchema(out.sdl);
    expect(directives(annotated, 'Mutation.testPluginMutation')).toEqual([]);
    expect(out.report.mutationsWithAutomaticInvalidation).toEqual(['Mutation.testPluginMutation']);
    expect(
      directives(annotated, 'Mutation.addItemToOrder').some((d) => d.name.value === 'invalidate'),
    ).toBe(true);
  });

  it('warns when a localized custom field is released under one coordinate only', () => {
    const one = annotateSchema(
      schemas.schema,
      { ...cache, release: ['Product.customFields.label'] },
      noFacts,
      schemas.coreSchema,
    );
    expect(one.report.warnings.join('\n')).toContain('ProductTranslation.customFields.label');
    const reverse = annotateSchema(
      schemas.schema,
      { ...cache, release: ['ProductTranslation.customFields.label'] },
      noFacts,
      schemas.coreSchema,
    );
    expect(reverse.report.warnings.join('\n')).toContain("'Product.customFields.label'");
    const both = annotateSchema(
      schemas.schema,
      {
        ...cache,
        release: ['Product.customFields.label', 'ProductTranslation.customFields.label'],
      },
      noFacts,
      schemas.coreSchema,
    );
    expect(both.report.warnings).toEqual([]);
    // A non-localized custom field has no translation counterpart.
    const plain = annotateSchema(
      schemas.schema,
      { ...cache, release: ['Product.customFields.material'] },
      noFacts,
      schemas.coreSchema,
    );
    expect(plain.report.warnings).toEqual([]);
  });
});

describe('detectVendureFacts', () => {
  it('reports the default strategies as not custom', async () => {
    const { config } = await buildShopSchemas({ ...testConfig, plugins: [] });
    expect(detectVendureFacts(config)).toEqual(noFacts);
  });

  it('accepts AddressBasedTaxZoneStrategy and an explicit default price strategy', async () => {
    const { config } = await buildShopSchemas({
      ...testConfig,
      plugins: [],
      taxOptions: { taxZoneStrategy: new AddressBasedTaxZoneStrategy() },
      catalogOptions: {
        productVariantPriceCalculationStrategy: new DefaultPriceStrategy(),
      },
    });
    expect(detectVendureFacts(config)).toEqual(noFacts);
  });

  it('detects a custom tax zone strategy and a custom price strategy', async () => {
    const { config } = await buildShopSchemas({
      ...testConfig,
      plugins: [],
      taxOptions: { taxZoneStrategy: new CustomTaxZoneStrategy() },
      catalogOptions: { productVariantPriceCalculationStrategy: new CustomPriceStrategy() },
    });
    expect(detectVendureFacts(config)).toEqual({
      customTaxZoneStrategy: true,
      customPriceStrategy: true,
    });
  });
});

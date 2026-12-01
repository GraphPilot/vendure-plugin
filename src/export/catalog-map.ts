/**
 * The catalog: Shop API types and root fields that are the same for every visitor of a channel,
 * language and currency, so GraphPilot may cache them publicly. Everything else stays
 * unannotated, which GraphPilot reads as `maxAge: 0` (not cached).
 *
 * This table is the source of truth; keep the README and docs in sync when it changes.
 */

/** Object types cached with the default `maxAge` and `swr`. */
export const CATALOG_TYPES: readonly string[] = [
  'Asset',
  'Channel',
  'Collection',
  'Country',
  'Facet',
  'FacetValue',
  'Product',
  'ProductOption',
  'ProductOptionGroup',
  'ProductVariant',
  'SearchResponse',
  'SearchResult',
];

/** `Query` fields cached with the default `maxAge` and `swr`. */
export const CATALOG_ROOT_FIELDS: readonly string[] = [
  'activeChannel',
  'availableCountries',
  'collection',
  'collections',
  'facet',
  'facets',
  'product',
  'products',
  'search',
];

/**
 * Types whose content belongs to one customer, order or session. A field returning one of them
 * (or a union or interface that may resolve to one) never inherits a cached parent's lifetime.
 */
export const PRIVATE_TYPES: readonly string[] = ['Order', 'Customer', 'CurrentUser'];

/**
 * `Query` fields that are customer, order or session specific. They stay uncached by design and
 * are therefore not listed as `not-in-catalog-map` in the report.
 */
export const PRIVATE_ROOT_FIELDS: readonly string[] = [
  'activeCustomer',
  'activeOrder',
  'eligiblePaymentMethods',
  'eligibleShippingMethods',
  'me',
  'nextOrderStates',
  'orderByCode',
];

/**
 * Explicit surrogate keys. `SearchResult` has no `id`; purge rules address it by variant and by
 * product, so it gets one single-field key for each (`@surrogateKey` defines exactly one key per
 * use and is repeatable).
 */
export const SURROGATE_KEYS: Readonly<Record<string, readonly string[]>> = {
  SearchResult: ['productVariantId', 'productId'],
};

/**
 * Fields that get `@surrogateKey(ignore: true)`, which switches off the key GraphPilot derives
 * from every `ID` field and the field it injects to read it.
 *
 * `Collection.parentId` is declared `ID!`, but Vendure (3.8.0) answers null for the root
 * collection, and the Shop API returns that root collection as `parent` of every top-level
 * collection. The injected field then fails as a GraphQL error, and a response with errors is
 * never cached, which would leave navigation queries selecting `parent` uncached. The purge
 * rules address collections by `id`, so the `parentId` key is not needed.
 */
export const SURROGATE_KEY_IGNORED_FIELDS: readonly string[] = ['Collection.parentId'];

/**
 * Fields whose value depends on the price and tax strategies (see the price guard).
 * `taxRateApplied` depends on the tax zone; guarding it also keeps its `TaxRate` subtree uncached.
 */
export const PRICE_FIELDS: readonly string[] = [
  'ProductVariant.price',
  'ProductVariant.priceWithTax',
  'ProductVariant.taxRateApplied',
  'SearchResult.price',
  'SearchResult.priceWithTax',
];

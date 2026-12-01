# Changelog

## 0.1.0 (2026-12-01)

First version of `@graphpilot/vendure-plugin` for Vendure `^3.6.0`.

### Features

- `vendure-graphpilot export` writes `gpilot.toml` and an annotated `schema.graphql` for the Shop
  API from the Vendure config, without a database. Catalog types and root fields are cached with
  `cache.defaults` (`maxAge` 3600, `swr` 86400); customer, order and session data is never
  cached. Every other root field, including one added by a plugin, gets an explicit `maxAge` of
  0 unless `cache.overrides` names it. Custom fields and fields added by plugins stay uncached until listed in
  `cache.release`; `cache.overrides` sets lifetimes per type or field. A price guard leaves
  price fields uncached under a custom tax zone or price calculation strategy unless
  `cache.allowCustomPricing` is set. The export prints a report of everything it left uncached.
- Every core Shop API mutation gets `@invalidate(automatic: false)`, so cart and checkout
  mutations do not purge cached catalog entries. Mutations added by plugins keep automatic
  invalidation and are listed in the export report. Needs a GraphPilot runtime with
  `@invalidate` support: an older runtime accepts the export but ignores the directive; cart and
  checkout mutations then purge catalog entries.
- Responses are partitioned by channel token (query parameter or header), `languageCode` and
  `currencyCode`. `cache.channels`, `cache.languages` and `cache.currencies` limit the cached
  values; other values bypass the cache. A Shop API request that repeats one of these query
  parameters gets `400` with code `GRAPHPILOT_DUPLICATE_PARAMETER`, and one whose query string
  has more than 1000 pairs gets `400` with code `GRAPHPILOT_TOO_MANY_PARAMETERS`.
- Purges on Vendure events (products, variants, stock, collections, facets, product options and
  option groups, assets, countries, tax rates, channels, zones), buffered for `bufferTimeMs`
  (default 2000) after the last event and at most `maxBufferWaitMs` (default 10000) after the
  first, soft by default, at most 1000 keys per call, retried on network errors, `408`,
  `429` and `5xx` (honoring `Retry-After`). Search-related keys get a second soft purge
  after `searchRepurgeDelayMs` (default 30000). Every product update and every variant creation
  or update soft-purges `vc:search`, so cached searches pick up items that newly match them.
  Every product update and every product channel assignment also soft-purges `q:products`, since
  a product list that a rename, a reorder or a new channel affects does not carry the product's
  key. Rules are replaceable through `purgeRules`.
- At shutdown, buffered events and pending search re-purges are sent right away, waiting up to
  5 seconds, instead of being dropped.
- The export sets `@surrogateKey(ignore: true)` on `Collection.parentId`, which Vendure answers
  with `null` for its root collection although the field is `ID!`.
- `Surrogate-Key` tags on Shop API `search` and `collection` responses for the collections,
  facet values and search index they depend on.
- Apollo's default `Cache-Control: no-store` is removed from Shop API query responses. A
  `Cache-Control` header a resolver or another plugin set is kept.
- Origin guard for GraphPilot request signatures on the Shop API: shadow mode by default,
  `requireSignature: true` refuses failures with `401`. Supports several signing keys for
  rotation, `bypassToken` (header `x-graphpilot-bypass-token`) and `maxBodySize`.
- Log-only mode without `serviceId` and `apiKey`, or with `logOnly: true`.
- Drift check at startup that warns when the Shop API or the options changed since the last
  export (`driftCheck`, default `true`).
- `vendure-graphpilot verify` sends one test purge; `vendure-graphpilot purge --search` purges
  cached search results.
- Testing helpers at `@graphpilot/vendure-plugin/testing`: `createFakeGraphPilotApi` and
  `signRequestForTests`.

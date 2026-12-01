<p align="center">
  <a href="https://graphpilot.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/GraphPilot/vendure-plugin/main/.github/assets/graphpilot-logo-dark.svg">
      <img alt="GraphPilot" src="https://raw.githubusercontent.com/GraphPilot/vendure-plugin/main/.github/assets/graphpilot-logo-light.svg" width="460">
    </picture>
  </a>
</p>

<h1 align="center">GraphPilot for Vendure</h1>

<p align="center">
  Put a <a href="https://vendure.io">Vendure</a> 3 Shop API behind the GraphPilot GraphQL edge cache,<br>
  with a configuration derived from your actual Vendure setup.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@graphpilot/vendure-plugin"><img alt="npm" src="https://img.shields.io/npm/v/@graphpilot/vendure-plugin?color=4488b5"></a>
  <a href="https://github.com/GraphPilot/vendure-plugin/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/GraphPilot/vendure-plugin/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Vendure ^3.6" src="https://img.shields.io/badge/vendure-%5E3.6-36404e">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-36404e"></a>
</p>

<p align="center">
  <a href="https://docs.graphpilot.io/connect/vendure">Docs</a> ·
  <a href="https://graphpilot.io">GraphPilot</a> ·
  <a href="https://github.com/GraphPilot/vendure-plugin/blob/main/CHANGELOG.md">Changelog</a>
</p>

## What it does

- **Export.** `npx vendure-graphpilot export` loads your Vendure config (no database needed),
  builds the real Shop API schema with your custom fields and other plugins' extensions, and
  writes `gpilot.toml` and an annotated `schema.graphql` that you deploy with `gpilot deploy`.
  Catalog data is cached; customer, order and session data never is.
- **Cart and checkout mutations do not purge the catalog.** The export marks every core Shop API
  mutation with `@invalidate(automatic: false)`, so `addItemToOrder` and friends, whose `Order`
  responses contain products, variants and assets, do not purge cached catalog entries.
- **Purges on Vendure events.** Admin API writes never pass through the edge, so the plugin
  listens on Vendure's EventBus and sends purges to the GraphPilot API, soft by default.
- **Runtime tags.** Shop API `search` and `collection` responses get a `Surrogate-Key` header
  with keys for what they depend on but do not contain (a collection, a facet value, the search
  index). Every product update and every variant creation or update purges all cached searches
  softly, so a search result, even an empty one, picks up an item that newly matches it; product
  updates and channel assignments purge the cached product lists the same way.
- **Removes Apollo's default `Cache-Control: no-store`** from Shop API query responses, which
  would otherwise stop GraphPilot from caching anything. Mutations and the Admin API keep it. A
  `Cache-Control` header a resolver or another plugin set before Apollo's is kept, so a
  deliberate `no-store` still stops the edge from storing that response.
- **Origin guard.** Verifies GraphPilot's request signature (`gp-timestamp`, `gp-signature`) on
  the Shop API, first in a shadow mode that only logs, then enforcing.
- **Drift check.** At startup, Vendure compares its Shop API with the last export and warns when
  the edge runs an outdated configuration.
- **Works before you have an account.** Without credentials, purges are logged instead of sent.

## Requirements

- A GraphPilot account. GraphPilot is offered to businesses only.
- Vendure `^3.6.0` and Node.js 20.12 or later.
- GraphPilot runtime 1.11.0 or later, the first with `@invalidate` support, so cart and checkout
  mutations do not purge the catalog. The exported `gpilot.toml` says so in its header;
  `gpilot service runtime show` shows the runtime version a service runs. An older runtime accepts
  the export but ignores the directive; cart and checkout mutations then purge catalog entries.

- For a TypeScript Vendure config, `ts-node` (what Vendure's own CLI uses) or `tsx` in your
  project, so the CLI can load it. A compiled `.js` config needs neither.

## Setup

1. **Log in to GraphPilot** with the [`gpilot` CLI](https://docs.graphpilot.io/cli) and create an
   organization:

   ```bash
   gpilot auth login
   gpilot organization create --name "Your Shop" --confirm-business --accept-terms
   ```

2. **Create a service** for your Vendure server. The URL is its scheme and host, without a path:

   ```bash
   gpilot service create --name shop-api --url https://vendure.example.com --no-deploy
   ```

   The command prints two things you need below:
   - the **signing key** (shown only once),
   - the **service hostname**, for example `https://shop-api.k7m2qp.graphpilot.cloud`. Its first
     part, `shop-api`, is the service's **slug**.

3. **Create an API key** in the [GraphPilot portal](https://cockpit.graphpilot.io) under
   **Settings → API keys**, with only the `cache:purge` permission.

4. **Set three environment variables** for Vendure (server and worker):

   ```bash
   GRAPHPILOT_SERVICE_ID=shop-api        # the slug from step 2
   GRAPHPILOT_API_KEY=...                # the API key from step 3
   GRAPHPILOT_SIGNING_KEY=...            # the signing key from step 2
   ```

5. **Install the plugin** and add it to `vendure-config.ts`:

   ```bash
   npm install @graphpilot/vendure-plugin
   ```

   ```ts
   import { GraphPilotPlugin } from '@graphpilot/vendure-plugin';

   export const config: VendureConfig = {
     // ...
     plugins: [
       GraphPilotPlugin.init({
         serviceId: process.env.GRAPHPILOT_SERVICE_ID,
         apiKey: process.env.GRAPHPILOT_API_KEY,
         signingKey: process.env.GRAPHPILOT_SIGNING_KEY,
         cache: {
           channels: ['default-channel-token'],
           languages: ['en', 'de'],
           currencies: ['EUR'],
         },
       }),
     ],
   };
   ```

   Set `channels`, `languages` and `currencies` to what your storefront uses (see
   [Channels, languages and currencies](#channels-languages-and-currencies)).

6. **Export the configuration and deploy it** to GraphPilot:

   ```bash
   npx vendure-graphpilot export
   cd graphpilot && gpilot deploy
   ```

   The first deployment brings the service hostname online; it can take a few minutes until every
   location serves it. Read the export report it prints (see
   [The export report](#the-export-report)).

7. **Point your storefront** at the service hostname plus the Shop API path:
   `https://shop-api.k7m2qp.graphpilot.cloud/shop-api`.

8. **Check that it works:**
   - `npx vendure-graphpilot verify` sends a test purge; it shows up on the **Purges** page of
     the portal.
   - Send the same catalog query twice through the service hostname: the second answer carries
     `gp-cache: HIT`.
   - Edit a product in the Vendure dashboard and reload it in the storefront: the change is there.

9. **Only accept traffic from GraphPilot.** Watch the Vendure log for origin guard warnings for a
   while. When real traffic causes none, set `requireSignature: true` and deploy Vendure. From then
   on, direct calls to the Shop API are refused with `401`; give anything that has to call Vendure
   directly (code generation, server-side rendering, health checks) the `bypassToken` first (see
   [Origin guard](#origin-guard)).

### Good to know

- **Open the Vendure dashboard on Vendure's own host**, not on the service hostname. GraphPilot
  only serves the Shop API, so the dashboard's Admin API calls through it are refused with
  `NOT_A_GRAPHQL_PATH`.
- **Send `Authorization` only with a session token.** A storefront that sends
  `Authorization: Bearer null` gets a new session cookie from Vendure on every response, and a
  response that sets a cookie is never cached.
- **Export and deploy again** after every Vendure release that changes the schema, the plugin
  options or the plugin version; the [drift check](#drift-check) warns when you forgot. In CI,
  log in with an API key in `GPILOT_TOKEN` that has `service:edit` and `deployment:edit` (not the
  purge key) and name the service: `cd graphpilot && gpilot deploy --service shop-api`.

## Options

All options are optional. Every one of them is read from `GraphPilotPlugin.init({ ... })`; the
plugin does not read environment variables itself.

| Option                 | Type                 | Default                       | Description                                                                                                                                                                   |
| ---------------------- | -------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serviceId`            | `string`             | none                          | The service's slug, the first part of its hostname (`shop-api` in `shop-api.k7m2qp.graphpilot.cloud`). Without it, purges are logged, not sent.                               |
| `apiKey`               | `string`             | none                          | GraphPilot API key with `cache:purge`. Without it, purges are logged, not sent.                                                                                               |
| `signingKey`           | `string \| string[]` | none                          | The service's signing key. Several keys are all accepted, for a key rotation. Without one, the origin guard is off.                                                           |
| `requireSignature`     | `boolean`            | `false`                       | `false`: requests failing the signature check are logged and let through (shadow mode). `true`: they are refused with `401`. `true` without a `signingKey` throws at startup. |
| `bypassToken`          | `string`             | none (disabled)               | Requests with this value in the `x-graphpilot-bypass-token` header pass the origin guard unsigned. For server-side callers that go straight to Vendure.                       |
| `maxBodySize`          | `string \| number`   | `'100kb'`                     | Largest JSON or form body the origin guard reads on the Shop API, in bytes or as a size such as `'1mb'`. If you raised Vendure's body limit, set the same value here.         |
| `logOnly`              | `boolean`            | `false`                       | Log purges with their keys instead of sending them, even with credentials.                                                                                                    |
| `purgeRules`           | `PurgeRule[]`        | `defaultPurgeRules`           | The rules that turn Vendure events into purges. Replaces the defaults; spread `defaultPurgeRules` to extend them.                                                             |
| `bufferTimeMs`         | `number`             | `2000`                        | A rule purges this long after its last event. A rule's own `bufferTimeMs` wins.                                                                                               |
| `maxBufferWaitMs`      | `number`             | `10000`                       | Longest time a rule holds its first buffered event, so a steady stream of events cannot postpone a purge forever. Caps `bufferTimeMs`.                                        |
| `searchRepurgeDelayMs` | `number`             | `30000`                       | Delay of the second, soft purge of search-related keys (see [Purging](#purging)).                                                                                             |
| `apiBaseUrl`           | `string`             | `'https://api.graphpilot.io'` | Base URL of the GraphPilot API. For tests against a local fake.                                                                                                               |
| `exportDir`            | `string`             | `'./graphpilot'`              | Where `export` writes and where the drift check reads `gpilot.toml`. Relative to the working directory of the process (the CLI or Vendure).                                   |
| `driftCheck`           | `boolean`            | `true`                        | Compare the running Shop API with the last export at startup. Set `false`, for example, in containers that do not ship `gpilot.toml`.                                         |
| `cache`                | `CacheOptions`       | see below                     | What the export caches and how responses are partitioned.                                                                                                                     |

`cache` (read by `vendure-graphpilot export`; a change needs a new export and deploy):

| Option                     | Type                                               | Default                        | Description                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cache.defaults`           | `{ maxAge: number; swr: number }`                  | `{ maxAge: 3600, swr: 86400 }` | Lifetime and stale-while-revalidate window, in seconds, of cached catalog types and root fields.                                                                                              |
| `cache.overrides`          | `Record<string, { maxAge: number; swr?: number }>` | `{}`                           | Lifetime per coordinate: `Type`, `Type.field` or `Type.customFields.name`, for example `'ProductVariant.stockLevel': { maxAge: 300 }`. Wins over everything else. Mutations are never cached. |
| `cache.release`            | `string[]`                                         | `[]`                           | Custom fields and plugin fields of cached types to cache like their parent, for example `'Product.customFields.material'` or `'SearchResult.inStock'`.                                        |
| `cache.channels`           | `string[]`                                         | `[]`                           | Channel tokens the edge caches. Requests with another token bypass the cache. Empty: every token gets its own cache variant.                                                                  |
| `cache.languages`          | `string[]`                                         | `[]`                           | `languageCode` values the edge caches; others bypass the cache. Empty: every value gets its own variant.                                                                                      |
| `cache.currencies`         | `string[]`                                         | `[]`                           | `currencyCode` values the edge caches; others bypass the cache. Empty: every value gets its own variant.                                                                                      |
| `cache.allowCustomPricing` | `boolean`                                          | `false`                        | Cache price fields although a custom tax zone strategy or price calculation strategy is configured (see [What gets cached](#what-gets-cached)).                                               |

The package also exports `defaultPurgeRules`, `PurgeRule`, the key helpers `entityKey`, `typeKey`
and `vcKey`, and the types `GraphPilotPluginOptions`, `CacheOptions`, `PurgeBatch` and
`PurgeRuleConfig`.

### Startup messages

- `GraphPilot purges are logged, not sent: ...`: `serviceId` or `apiKey` is missing. Each purge
  is logged at info level with its keys.
- `GraphPilot origin guard is off: ...`: no `signingKey`, no signature check.
- `GraphPilot origin guard is not active: ...`: the guard cannot be limited to the Shop API when
  `shopApiPath` is `/`, so it is not mounted. Serve the Shop API under its own path.
- The drift check messages, see [Drift check](#drift-check).

The plugin never fails a Vendure startup or an Admin request because the GraphPilot API is down
or refuses a purge. Two configuration errors do stop startup: `requireSignature: true` without a
`signingKey`, and a `maxBodySize` that is not a valid size.

## What gets cached

The export annotates the Shop API schema; GraphPilot caches a response only if every field it
selects is cacheable, and for the shortest lifetime among them.

- **Catalog types**, cached with `cache.defaults`: `Asset`, `Channel`, `Collection`, `Country`,
  `Facet`, `FacetValue`, `Product`, `ProductOption`, `ProductOptionGroup`, `ProductVariant`,
  `SearchResponse`, `SearchResult`. Nested non-catalog types (translations, prices, lists)
  inherit the lifetime of their cached parent.
- **Catalog root fields**: `activeChannel`, `availableCountries`, `collection`, `collections`,
  `facet`, `facets`, `product`, `products`, `search`.
- **Never cached**: `Order`, `Customer`, `CurrentUser` and anything that can lead to them, the
  root fields `activeCustomer`, `activeOrder`, `eligiblePaymentMethods`,
  `eligibleShippingMethods`, `me`, `nextOrderStates`, `orderByCode`, and every other root field
  not in the catalog list, including root fields added by plugins. Each of these root fields gets
  an explicit `@cacheControl(maxAge: 0)`, so one that returns a catalog type (a plugin's
  `myRecommendations: [Product!]!`, say) does not take that type's lifetime; only a
  `cache.overrides['Query.field']` entry caches it. All mutations.
- **Custom fields** on cached types are left uncached until you list them in `cache.release`,
  because the plugin cannot know whether a custom field is the same for every visitor. A
  localized custom field has two coordinates, `Product.customFields.x` and
  `ProductTranslation.customFields.x`; release both (the export warns when you release only one).
- **Fields added by other plugins** to cached types are left uncached until released. This
  includes fields from Vendure's own search plugins, such as `SearchResult.inStock` from
  `DefaultSearchPlugin` with `indexStockStatus`; the export report names them with a ready-made
  `cache.release` line. A root field added by a plugin cannot be released; give it a lifetime
  with `cache.overrides['Query.field']`.
- **Price guard.** When `taxOptions.taxZoneStrategy` is neither the default nor
  `AddressBasedTaxZoneStrategy`, or `catalogOptions.productVariantPriceCalculationStrategy` is not
  the default, prices may differ per customer. Then `ProductVariant.price`,
  `ProductVariant.priceWithTax`, `ProductVariant.taxRateApplied`, `SearchResult.price` and
  `SearchResult.priceWithTax` stay uncached unless `cache.allowCustomPricing` is `true`. A
  subclass of a default strategy counts as custom.
- **`Collection.parentId` gets `@surrogateKey(ignore: true)`.** GraphPilot keys every `ID` field
  and adds it to the query to read it. Vendure declares `Collection.parentId` as `ID!` but answers
  `null` for its root collection, which the Shop API returns as `parent` of every top-level
  collection, so the added field would fail and leave a navigation query that selects `parent`
  uncached. Collections are purged by `id`, so nothing is lost.

The plugin caches nothing per customer: there is no private caching.

## Channels, languages and currencies

Every cached response is partitioned by channel, language and currency, read the way Vendure
reads them: the channel token from the query parameter named by `apiOptions.channelTokenKey`
(default `vendure-token`) if it is non-empty, else from the header of that name; language and
currency from the `languageCode` and `currencyCode` query parameters. A request without one
shares a default variant. A request with an empty channel token query parameter bypasses the
cache.

**Set the allowlists.** Without `cache.channels`, `cache.languages` and `cache.currencies`, any
`vendure-token`, `languageCode` or `currencyCode` value a caller sends creates its own cache
variant. With them, a request with an unlisted value bypasses the cache (it is still answered by
Vendure), so the number of variants is bounded by your lists.

**Repeated parameters are refused.** The edge files a response under the first value of a
repeated query parameter, while Vendure does not read a repeated parameter as that value. So the
plugin answers a Shop API request that repeats `languageCode`, `currencyCode` or the
`channelTokenKey` parameter with `400` and
`{"errors":[{"message":"Query parameter <name> appears more than once","extensions":{"code":"GRAPHPILOT_DUPLICATE_PARAMETER","parameter":"<name>"}}]}`,
whether or not the origin guard is on. GraphPilot does not store a `4xx` response by default.

**Long query strings are refused.** Express reads at most 1000 query pairs (every `&`-separated
part counts, empty ones too) and drops the rest, so Vendure would not see a `languageCode`,
`currencyCode` or channel token placed after them while the edge still files the response under
it. A Shop API request whose query string has more than 1000 pairs gets `400` and
`{"errors":[{"message":"Query string has more than 1000 parameters","extensions":{"code":"GRAPHPILOT_TOO_MANY_PARAMETERS"}}]}`.

`channelTokenKey` must not be `x-vc-channel`, `x-vc-language` or `x-vc-currency`, and may only
contain letters, digits, `_`, `-` and `.`; the export refuses it otherwise.

## The export report

`vendure-graphpilot export` prints what it did and what it left out:

```
GraphPilot export

  wrote graphpilot/gpilot.toml
  wrote graphpilot/schema.graphql
  schema-hash: 362e3522...

Left uncached (4): selecting one makes the response uncached
  Product.customFields.warrantyMonths  custom field
  Query.activePaymentMethods           not in the catalog map
  Query.activeShippingMethods          not in the catalog map
  SearchResult.inStock                 field added by a plugin
  Release a field that is the same for every caller with cache.release.

Hint: SearchResult.inStock comes from Vendure's search plugin.
  If a value up to maxAge old is acceptable, release it in the plugin options:
  cache: { release: ['SearchResult.inStock'] }

Next: run `gpilot deploy` in graphpilot.
```

- **Left uncached**: each field with its reason. `custom field` and `field added by a plugin`
  can be released with `cache.release`; `not in the catalog map` is a root field the plugin does
  not cache; the price guard reason starts with `price under a custom`. A query selecting one of
  these fields is not cached at all.
- **Released**: the `cache.release` entries that matched.
- **Mutations added by plugins that keep GraphPilot's automatic invalidation**: only core Vendure
  mutations get `@invalidate(automatic: false)`. A plugin mutation keeps automatic invalidation:
  GraphPilot purges the entities its response contains. Check that each listed mutation should do
  that.
- **Warnings**: release or override entries that match nothing, a released localized custom field
  without its counterpart, a catalog type missing from the schema, and the price guard.

`--json` prints the same report plus `schemaHash` as JSON and nothing else. `--debug` makes
GraphPilot send `gp-surrogate-key` on responses, for troubleshooting.

## CLI

The `vendure-graphpilot` command has three subcommands. Each takes `--config <path>`; without it,
it uses the first of `src/vendure-config.ts`, `vendure-config.ts`, `dist/vendure-config.js` and
`vendure-config.js` in the working directory. It loads `.env` from the working directory (without
overriding variables already set) and reads the config file's `config` export, its default
export, or the first export that looks like a Vendure config.

| Command          | What it does                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `export`         | Writes `gpilot.toml` and `schema.graphql` to `exportDir` (or `--out <dir>`) and prints the report. Options: `--out`, `--json`, `--debug`. No database connection.                           |
| `verify`         | Sends one hard purge of `vc:graphpilot-verify` to check `serviceId` and `apiKey`. It shows up on the **Purges** page of the portal. Exit code `1` with the reason if GraphPilot refuses it. |
| `purge --search` | Soft-purges `vc:search`, every cached search result. Run it after Vendure's pending search index updates (see [Limitations](#limitations)).                                                 |

`verify` and `purge` send even when `logOnly` is set, and need both `serviceId` and `apiKey`.

## Purging

Each rule collects its events until `bufferTimeMs` (default 2 s) have passed without a new one,
or `maxBufferWaitMs` (default 10 s) after the first, whichever comes first. Then it sends the
merged keys to `POST https://api.graphpilot.io/purge`, at most 1000 keys per call. A soft purge marks entries
stale, so they are served once more while GraphPilot fetches a fresh copy (within the `swr`
window); a hard purge removes them.

| Event                         | Keys                                                                                                                                                                                         | Mode                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `ProductEvent` updated        | `Product:id:<id>`, `SearchResult:productId:<id>`, `q:products`, `vc:search`                                                                                                                  | soft                 |
| `ProductEvent` deleted        | `Product:id:<id>`, `SearchResult:productId:<id>`                                                                                                                                             | hard                 |
| `ProductEvent` created        | `q:products`, `vc:search`                                                                                                                                                                    | soft                 |
| `ProductVariantEvent`         | `ProductVariant:id:<id>`, `SearchResult:productVariantId:<id>`, `Product:id:<productId>`, `SearchResult:productId:<productId>`, `vc:search`; plus `q:products` when an update sets `enabled` | soft, hard on delete |
| `ProductChannelEvent`         | `Product:id:<id>`, `SearchResult:productId:<id>`, `vc:search`; plus `q:products`, soft                                                                                                       | hard                 |
| `ProductVariantChannelEvent`  | `ProductVariant:id:<id>`, `SearchResult:productVariantId:<id>`, `Product:id:<productId>`, `SearchResult:productId:<productId>`, `vc:search`                                                  | hard                 |
| `StockMovementEvent`          | `ProductVariant:id:<id>`, `SearchResult:productVariantId:<id>`, `SearchResult:productId:<productId>` per stock movement                                                                      | soft                 |
| `CollectionModificationEvent` | `Collection:id:<id>`, `vc:collection:<id>`, `vc:collection-slug:<slug>` for the slug in every language                                                                                       | soft                 |
| `CollectionEvent`             | `Collection:id:<id>`; plus `q:collections` when created                                                                                                                                      | soft, hard on delete |
| `FacetEvent`                  | `Facet:id:<id>`, plus `FacetValue:id:<id>` and `vc:facet-value:<id>` for each value loaded on the event; plus `q:facets` when created                                                        | soft, hard on delete |
| `FacetValueEvent`             | `FacetValue:id:<id>`, `vc:facet-value:<id>`, `Facet:id:<facetId>`                                                                                                                            | soft, hard on delete |
| `ProductOptionEvent`          | `ProductOption:id:<id>`                                                                                                                                                                      | soft, hard on delete |
| `ProductOptionGroupEvent`     | `ProductOptionGroup:id:<id>`                                                                                                                                                                 | soft, hard on delete |
| `AssetEvent`                  | `Asset:id:<id>`                                                                                                                                                                              | soft                 |
| `CountryEvent`                | the type key `Country`, `Country:id:<id>`                                                                                                                                                    | soft, hard on delete |
| `TaxRateEvent`, `ZoneEvent`   | the type keys `Product`, `ProductVariant`, `SearchResponse`                                                                                                                                  | hard                 |
| `ChannelEvent`                | the type keys `Product`, `ProductVariant`, `SearchResponse`, `Channel`                                                                                                                       | hard                 |

Details:

- `Product:id:<productId>` and `SearchResult:productId:<productId>` for a variant are read from
  the variant's `productId` or loaded `product`; if neither is available they are left out (the
  variant keys are still purged). `SearchResult:productId` covers searches with
  `groupByProduct: true`, whose results are tagged with the product.
- `q:products`, `q:collections` and `q:facets` are the keys of the `products`, `collections` and
  `facets` list queries, so a new item, or a product or variant switched on or off, shows up in
  cached lists.
- `vc:search` is purged on every product update and on every variant creation and update, not
  only when `enabled` changes: a search result is tagged only with the items it contains, so a
  renamed product or a new variant that now matches a cached search (even an empty one) has no
  key in it. A deleted variant does not purge `vc:search`; its own keys are purged hard.
- A stock movement whose variant relation is not loaded is skipped.
- `CollectionModificationEvent` fires after Vendure has updated the collection's contents, so its
  keys are purged once.

**Search lags the index.** Vendure's search plugins update their index through the job queue, a
moment after the event. So every search-related key (`SearchResult:*`, `vc:search`,
`vc:facet-value:*`) is purged twice: with the event, and again, soft, after
`searchRepurgeDelayMs` (default 30 s).

**Failures.** A purge that fails with a network error, `408`, `429` or a `5xx` is retried up to
three times: after the `Retry-After` the response carries (seconds or an HTTP date, at most 60
seconds), otherwise after 1, 4 and 16 seconds. Other `4xx` responses are not retried. Each
failure is logged once with plain advice: `401` names `GRAPHPILOT_API_KEY`, `403` the missing
`cache:purge` permission, `404` `GRAPHPILOT_SERVICE_ID`. Empty keys and keys longer than 1024
characters are dropped (the long ones with a warning).

### Custom rules

```ts
import {
  GraphPilotPlugin,
  PurgeRule,
  defaultPurgeRules,
  entityKey,
} from '@graphpilot/vendure-plugin';
import { ProductOptionGroupChangeEvent } from '@vendure/core';

GraphPilotPlugin.init({
  // ...
  purgeRules: [
    ...defaultPurgeRules,
    // An option group assigned to or removed from a product has no default rule.
    new PurgeRule({
      eventType: ProductOptionGroupChangeEvent,
      bufferTimeMs: 5000,
      handler: (events) => [
        {
          keys: events.map((e) => entityKey('Product', 'id', e.product.id)),
          soft: true,
          search: false,
        },
      ],
    }),
  ],
});
```

A handler receives the buffered events and `{ injector }`, and returns batches of
`{ keys, soft, search }`. `search: true` schedules the delayed second purge for those keys. Keys
the plugin owns start with `vc:`; use another prefix for your own.

## Runtime tags

On Shop API query responses, the plugin adds a `Surrogate-Key` header (GraphPilot reads it and
does not pass it on to the client):

- `search(input)`: `vc:search`, plus `vc:collection:<id>` for `collectionId`,
  `vc:collection-slug:<slug>` for `collectionSlug`, and `vc:facet-value:<id>` for each id in
  `facetValueFilters` and `facetValueIds`.
- `collection(id | slug)`: `vc:collection:<id>` or `vc:collection-slug:<slug>`.

Arguments are read after resolving variables; a variable the request leaves out takes the
default value from the operation's variable definition.

These keys are what the purge rules above send, so a search filtered by a collection is refreshed
when the collection's contents change, even if the cached result was empty.

The values come from the request, so `vcKey` keeps only visible ASCII (except `,` and `%`) as it
is and percent-encodes everything else as UTF-8: the slug `日本` gives
`vc:collection-slug:%E6%97%A5%E6%9C%AC`, and a space or comma cannot add a key. The purge rules
use the same function, so the keys still match. A response gets at most 64 of these keys; a query
naming more drops the rest (logged at debug level).

## Origin guard

With a `signingKey`, the plugin checks GraphPilot's request signature on the Shop API path only.

- **Shadow mode** (`requireSignature: false`): failures are counted and let through. The Vendure
  log gets a summary on the first failure and after every 100 more, with a count per reason.
- **Enforce mode** (`requireSignature: true`): failures get `401` with
  `{"errors":[{"message":"Request signature invalid","extensions":{"code":"GRAPHPILOT_SIGNATURE_INVALID","reason":"<reason>"}}]}`.

Reasons: `missing` (no `gp-timestamp` or `gp-signature`), `stale` (timestamp more than 300
seconds off), `mismatch`, `unsupported-version` and `body-too-large` (a body above
`maxBodySize`).

- `OPTIONS` requests (CORS preflights) pass unchecked.
- `bypassToken`: a request with the matching `x-graphpilot-bypass-token` header passes unsigned.
  The header is removed before the request reaches Vendure. With `requireSignature: true`, every
  caller that reaches the Shop API without going through GraphPilot needs it: storefront code
  generation, server-side rendering or other server-side calls, and health checks that query the
  Shop API.
- The signature covers the exact body bytes. The guard reads JSON and form bodies itself.
  **Requests it cannot read raw fail closed** in enforce mode: a multipart body (such as a file
  upload through the Shop API) is counted as `mismatch`. A compressed body
  (`Content-Encoding: gzip` and the like) never arrives through GraphPilot: the edge refuses it on
  a GraphQL path (`INGRESS_UNREADABLE_GRAPHQL_REQUEST`, reason `coded_body`). Sent to Vendure
  directly, it needs the bypass token like any other unsigned request.
- `maxBodySize` (default `100kb`, NestJS's default): if you raised Vendure's body size limit, set
  the same value here. Otherwise larger requests count as `body-too-large`, and enforce mode
  refuses them. In shadow mode, a body above the limit sent without `Content-Length` (chunked)
  gets `413` even though shadow mode otherwise lets requests through.
- Rotating the signing key: pass both keys, `signingKey: [oldKey, newKey]`, until the rotation is
  done.

## Drift check

At startup (in the server process, not the worker), the plugin hashes the Shop API schema
together with the export-relevant options, the Shop API path, the channel token key, the pricing
strategies and the plugin version, and compares it with the `schema-hash` line in
`<exportDir>/gpilot.toml`:

- Different: a warning, `The Shop API schema or the GraphPilot options changed since the last
export ...`. The edge still runs the old configuration until you export and deploy again.
- No `gpilot.toml` (or no hash line in it): an info message, `No GraphPilot export found at ...`.

Both messages end with the commands to run from the Vendure project directory, with the resolved
export directory filled in:
`vendure-graphpilot export && gpilot deploy --config <exportDir>/gpilot.toml --schema <exportDir>/schema.graphql`.
`gpilot deploy` without `--config` and `--schema` reads the files from its working directory
only.

The check runs in the background and does not delay startup. `driftCheck: false` switches it off.

## What the edge does with the Shop API

The exported `gpilot.toml` declares only the Shop API path as a GraphQL path and keeps
introspection blocked:

- The Admin API and any other GraphQL path sent through the service hostname are refused with
  `404` and `NOT_A_GRAPHQL_PATH`. Keep the dashboard on Vendure directly.
- Introspection through the edge is refused. Run storefront code generation against Vendure
  directly; with `requireSignature: true` it has to send the `bypassToken` in the
  `x-graphpilot-bypass-token` header.
- Limits per operation: depth 12, 1000 selections, 16384 bytes, measured against Vendure's
  official storefront starters with headroom.

## Testing helpers

`@graphpilot/vendure-plugin/testing` exports:

- `createFakeGraphPilotApi()`: a local HTTP server that records `POST /purge` calls. Pass its
  `url` as `apiBaseUrl`; `respondWith(status)` simulates failures.
- `signRequestForTests({ method, pathAndQuery, body, key })`: the `gp-timestamp` and
  `gp-signature` headers GraphPilot would send, for testing an origin with the guard enabled.

## Coming from the Stellate plugin

| `@vendure-community/stellate-plugin` | `@graphpilot/vendure-plugin`                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `serviceName`                        | `serviceId`                                                                                                                        |
| `apiToken`                           | `apiKey` (a GraphPilot API key with `cache:purge`)                                                                                 |
| `purgeRules`                         | `purgeRules`, same `eventType`. `bufferTime` becomes `bufferTimeMs`; the handler returns key batches instead of calling a service. |
| `defaultBufferTimeMs`                | `bufferTimeMs`                                                                                                                     |
| `devMode`                            | `logOnly`                                                                                                                          |
| `debugLogging`                       | No option. Failures are logged at error level; `logOnly` logs every purge with its keys.                                           |
| `SearchResponse.cacheIdentifier`     | Not needed: runtime `Surrogate-Key` tags cover search dependencies without a schema extension.                                     |

Beyond purging, this plugin also generates the cache configuration, partitions by channel,
language and currency, and verifies request signatures.

## Next.js-style storefronts

When the storefront fetches from Vendure on the server and caches in its own data cache (Next.js
`fetch` caching, ISR), GraphPilot still takes load off Vendure, but the plugin's purges reach
GraphPilot only, not the storefront's cache. That cache keeps serving its copy until it expires
by its own rules. Server-side calls that go straight to Vendure can pass the origin guard with
`bypassToken`.

## Limitations

- **No private caching.** Customer, order and session data is never cached.
- **Search results lag the index.** A search result cached between the event and the index update
  is refreshed by the delayed re-purge after `searchRepurgeDelayMs`; if indexing takes longer,
  raise it. With `bufferUpdates: true` on the search plugin, the index changes only when you run
  pending updates; run `npx vendure-graphpilot purge --search` right after.
- **Shutdown waits at most 5 seconds for purges.** When Vendure stops, the plugin stops taking
  events, sends what is still buffered and the pending search re-purges right away, and waits up
  to 5 seconds for them. Purges still open after that are dropped and logged.
- **Plugin mutations keep automatic invalidation**, see [The export report](#the-export-report).
- **Needs GraphPilot runtime 1.11.0 or later** for `@invalidate`. An older runtime accepts the export
  but ignores the directive; cart and checkout mutations then purge catalog entries.

## License

MIT

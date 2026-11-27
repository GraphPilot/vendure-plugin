import type { RuntimeVendureConfig } from '@vendure/core';
import type { GraphQLSchema } from 'graphql';
import type { CacheOptions, ResolvedOptions } from '../options';
import { PLUGIN_VERSION } from './plugin-version';
import { canonicalSdl, schemaHash } from './schema-hash';
import { detectVendureFacts } from './vendure-facts';

/** The plugin's cache options with every export-relevant list filled in. */
export function exportCacheOptions(resolved: ResolvedOptions): Required<CacheOptions> {
  const cache = resolved.cache;
  return {
    defaults: cache.defaults,
    overrides: cache.overrides,
    release: cache.release ?? [],
    channels: cache.channels ?? [],
    languages: cache.languages ?? [],
    currencies: cache.currencies ?? [],
    allowCustomPricing: cache.allowCustomPricing,
  };
}

/**
 * The schema hash written into `gpilot.toml`. The one place that decides what goes into it, used
 * by `vendure-graphpilot export` and by the drift check at Vendure startup, so both always agree.
 * `schema` is the Shop API schema as Vendure builds it, before annotation.
 */
export function computeExportHash(
  schema: GraphQLSchema,
  resolved: ResolvedOptions,
  config: Pick<RuntimeVendureConfig, 'apiOptions' | 'taxOptions' | 'catalogOptions'>,
): string {
  const { shopApiPath, channelTokenKey } = config.apiOptions;
  return schemaHash(canonicalSdl(schema), exportCacheOptions(resolved), {
    shopApiPath,
    channelTokenKey,
    facts: detectVendureFacts(config as RuntimeVendureConfig),
    pluginVersion: PLUGIN_VERSION,
  });
}

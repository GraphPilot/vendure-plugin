import { createHash } from 'node:crypto';
import { lexicographicSortSchema, printSchema, type GraphQLSchema } from 'graphql';
import type { CacheOptions } from '../options';
import type { VendureFacts } from './vendure-facts';

/** Inputs besides the schema and the cache options that change what the export writes. */
export interface SchemaHashContext {
  shopApiPath?: string;
  channelTokenKey?: string;
  facts?: VendureFacts;
  /** The plugin version: a new version may annotate the same schema differently. */
  pluginVersion?: string;
}

/**
 * The Shop API schema printed in a stable order, the SDL `schemaHash` expects. Takes the schema
 * as Vendure built it, before annotation, so a running Vendure can compute the same hash from its
 * live schema.
 */
export function canonicalSdl(schema: GraphQLSchema): string {
  return printSchema(lexicographicSortSchema(schema));
}

/**
 * sha256 (hex) over the SDL and every option that changes the exported `gpilot.toml` or
 * annotated schema. List order and object key order do not change it. `debug` is left out: it
 * only switches a response header for troubleshooting.
 */
export function schemaHash(
  sdl: string,
  cache: Required<CacheOptions>,
  context: SchemaHashContext = {},
): string {
  const input = {
    v: 1,
    sdl,
    cache: {
      defaults: cache.defaults,
      overrides: cache.overrides,
      release: sorted(cache.release),
      channels: sorted(cache.channels),
      languages: sorted(cache.languages),
      currencies: sorted(cache.currencies),
      allowCustomPricing: cache.allowCustomPricing,
    },
    context,
  };
  return createHash('sha256').update(stableStringify(input)).digest('hex');
}

function sorted(list: string[]): string[] {
  return [...list].sort();
}

/** JSON with object keys sorted at every level; `undefined` members are left out. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

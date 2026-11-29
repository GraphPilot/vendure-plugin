import type { ApolloServerPlugin } from '@apollo/server';
import { dependencyKeys } from './dependency-keys';

const HEADER = 'Surrogate-Key';
const TAGGING_MARK = Symbol('graphpilot.tagging');

/** Whether an Apollo plugin is the one `createTaggingPlugin` made, so it is added only once. */
export function isTaggingPlugin(plugin: unknown): boolean {
  return typeof plugin === 'object' && plugin !== null && TAGGING_MARK in plugin;
}

/** True when `path` is the API path or below it, ignoring query string. */
export function isUnderPath(requestPath: string, apiPath: string): boolean {
  const clean = requestPath.split('?')[0];
  const base = '/' + apiPath.replace(/^\/+|\/+$/g, '');
  return clean === base || clean.startsWith(base + '/');
}

/** Merge new keys into an existing space separated header value, deduplicated. */
export function mergeKeys(existing: string | undefined, keys: string[]): string {
  const all = [...(existing ?? '').split(/[\s,]+/).filter(Boolean), ...keys];
  return [...new Set(all)].join(' ');
}

/**
 * Adds a `Surrogate-Key` header with runtime dependency keys to Shop API query
 * responses. Vendure applies `apolloServerPlugins` to both APIs and exposes no
 * API-type signal to them, so the Shop API is recognised by request path.
 */
export function createTaggingPlugin(getShopApiPath: () => string): ApolloServerPlugin {
  const plugin: ApolloServerPlugin = {
    async requestDidStart() {
      return {
        async willSendResponse(ctx) {
          try {
            // Apollo calls every willSendResponse in plugin order, each running synchronously
            // up to its first await, and appends its cache control plugin last. So whatever
            // Cache-Control is present now was set before Apollo's plugin ran: by a merchant
            // resolver hook or another plugin, never by Apollo's default.
            const presetCacheControl = ctx.response.http.headers.has('cache-control');
            // Apollo's cache control plugin sets its header in its own willSendResponse,
            // and Apollo runs all of them concurrently, so yield until it has run.
            await new Promise<void>((resolve) => setImmediate(resolve));
            const req = (ctx.contextValue as { req?: { originalUrl?: string; url?: string } })?.req;
            const url = req?.originalUrl ?? req?.url;
            if (!url || !isUnderPath(url, getShopApiPath())) return;
            if (!ctx.document || ctx.operation?.operation !== 'query') return;
            const keys = dependencyKeys(
              ctx.document,
              (ctx.request.variables ?? {}) as Record<string, unknown>,
              ctx.request.operationName ?? undefined,
            );
            const headers = ctx.response.http.headers;
            // Apollo's default `no-store` would make GraphPilot cache nothing: an
            // origin Cache-Control that constrains storage wins over the schema. Only
            // Apollo's own default is removed; a `no-store` set before it is kept.
            if (
              !presetCacheControl &&
              headers.get('cache-control')?.trim().toLowerCase() === 'no-store'
            ) {
              headers.delete('cache-control');
            }
            if (keys.length === 0) return;
            headers.set(HEADER, mergeKeys(headers.get(HEADER) ?? undefined, keys));
          } catch {
            // tagging must never break a response
          }
        },
      };
    },
  };
  return Object.assign(plugin, { [TAGGING_MARK]: true });
}

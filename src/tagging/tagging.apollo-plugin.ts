import type { ApolloServerPlugin } from '@apollo/server';
import { dependencyKeys } from './dependency-keys';

const HEADER = 'Surrogate-Key';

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
  return {
    async requestDidStart() {
      return {
        async willSendResponse(ctx) {
          try {
            const req = (ctx.contextValue as { req?: { originalUrl?: string; url?: string } })?.req;
            const url = req?.originalUrl ?? req?.url;
            if (!url || !isUnderPath(url, getShopApiPath())) return;
            if (!ctx.document) return;
            const keys = dependencyKeys(
              ctx.document,
              (ctx.request.variables ?? {}) as Record<string, unknown>,
              ctx.request.operationName ?? undefined,
            );
            if (keys.length === 0) return;
            const headers = ctx.response.http.headers;
            headers.set(HEADER, mergeKeys(headers.get(HEADER) ?? undefined, keys));
          } catch {
            // tagging must never break a response
          }
        },
      };
    },
  };
}

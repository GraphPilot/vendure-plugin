import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RuntimeVendureConfig } from '@vendure/core';

type Req = IncomingMessage & { originalUrl?: string };
type Next = (err?: unknown) => void;

/** Marks the handler, so configuring the same config twice mounts it once. */
const MARK = Symbol('graphpilot.duplicateParameterCheck');

function routeOf(apiPath: string): string {
  return '/' + apiPath.replace(/^\/+|\/+$/g, '');
}

function isUnder(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(route + '/');
}

/**
 * Express middleware that answers `400` when one of `names` appears more than once in the query
 * string. The edge files a response under the first value, while Vendure does not read a
 * repeated parameter as that value (it falls back to its default), so without this check a
 * response for the default language, currency or channel could be cached under another value.
 * Names are compared after percent-decoding, as Vendure reads them.
 */
export function createDuplicateParameterMiddleware(names: string[], exemptRoute?: string) {
  return function graphPilotDuplicateParameterCheck(req: Req, res: ServerResponse, next: Next) {
    if (req.method === 'OPTIONS') return next();
    const target = req.originalUrl ?? req.url ?? '/';
    const queryStart = target.indexOf('?');
    if (queryStart === -1) return next();
    if (exemptRoute && isUnder(target.slice(0, queryStart), exemptRoute)) return next();
    const params = new URLSearchParams(target.slice(queryStart + 1));
    const repeated = names.find((name) => params.getAll(name).length > 1);
    if (repeated === undefined) return next();
    const body = JSON.stringify({
      errors: [
        {
          message: `Query parameter ${repeated} appears more than once`,
          extensions: { code: 'GRAPHPILOT_DUPLICATE_PARAMETER', parameter: repeated },
        },
      ],
    });
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', Buffer.byteLength(body));
    res.end(body);
  };
}

/**
 * Mounts the duplicate parameter check on the Shop API route for `languageCode`, `currencyCode`
 * and the configured `channelTokenKey`, whatever the guard mode. Prepended with `beforeListen`,
 * so it runs before the origin guard and before any body is read. On a root Shop API path the
 * Admin API path is left out.
 */
export function registerDuplicateParameterCheck(config: RuntimeVendureConfig): void {
  const existing = config.apiOptions.middleware ?? [];
  if (existing.some((m) => (m.handler as unknown as Record<symbol, unknown>)[MARK])) return;
  const route = routeOf(config.apiOptions.shopApiPath);
  const names = [
    'languageCode',
    'currencyCode',
    config.apiOptions.channelTokenKey ?? 'vendure-token',
  ];
  const exempt = route === '/' ? routeOf(config.apiOptions.adminApiPath) : undefined;
  const handler = Object.assign(createDuplicateParameterMiddleware(names, exempt), {
    [MARK]: true,
  });
  config.apiOptions.middleware = [{ route, beforeListen: true, handler }, ...existing];
}

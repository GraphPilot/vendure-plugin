import type { RuntimeVendureConfig } from '@vendure/core';
import type { ResolvedOptions } from '../options';
import { createOriginGuardMiddleware } from './origin-guard.middleware';

/**
 * Adds the origin guard for the Shop API to `config.apiOptions.middleware`, unless the guard
 * is off. `beforeListen` mounts it on Express before NestJS registers its global body
 * parsers, so the guard reads the raw body bytes first; it is prepended so it also runs
 * before any other early middleware that might consume the body.
 */
export function registerOriginGuard(config: RuntimeVendureConfig, options: ResolvedOptions): void {
  if (options.guardMode === 'off') return;
  const route = '/' + config.apiOptions.shopApiPath.replace(/^\/+|\/+$/g, '');
  if (route === '/') {
    // Mounted on `/` the guard would cover every route, including the Admin API.
    options.warnings.push(
      'GraphPilot origin guard is not active: the Shop API path is the root path, and the guard ' +
        'cannot be limited to the Shop API there. Serve the Shop API under its own path, such as ' +
        'shop-api, to verify GraphPilot signatures.',
    );
    return;
  }
  config.apiOptions.middleware = [
    {
      route,
      beforeListen: true,
      handler: createOriginGuardMiddleware({
        mode: options.guardMode,
        keys: options.signingKeys,
        bypassToken: options.bypassToken,
        maxBodySize: options.maxBodySize,
      }),
    },
    ...(config.apiOptions.middleware ?? []),
  ];
}

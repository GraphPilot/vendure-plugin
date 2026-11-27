import type { RuntimeVendureConfig } from '@vendure/core';
import type { ResolvedOptions } from '../options';
import { createOriginGuardMiddleware } from './origin-guard.middleware';

/** Marks the guard handler, so configuring the same config twice mounts it once. */
const GUARD_MARK = Symbol('graphpilot.originGuard');

function routeOf(shopApiPath: string): string {
  return '/' + shopApiPath.replace(/^\/+|\/+$/g, '');
}

/**
 * The startup warning when the guard is configured but cannot be mounted, or `undefined`.
 * Mounted on `/` the guard would cover every route, including the Admin API.
 */
export function originGuardWarning(
  shopApiPath: string,
  options: Pick<ResolvedOptions, 'guardMode'>,
): string | undefined {
  if (options.guardMode === 'off' || routeOf(shopApiPath) !== '/') return undefined;
  return (
    'GraphPilot origin guard is not active: the Shop API path is the root path, and the guard ' +
    'cannot be limited to the Shop API there. Serve the Shop API under its own path, such as ' +
    'shop-api, to verify GraphPilot signatures.'
  );
}

/**
 * Adds the origin guard for the Shop API to `config.apiOptions.middleware`, unless the guard
 * is off or cannot be limited to the Shop API (see `originGuardWarning`, logged at bootstrap).
 * `beforeListen` mounts it on Express before NestJS registers its global body parsers, so the
 * guard reads the raw body bytes first; it is prepended so it also runs before any other early
 * middleware that might consume the body. Changes nothing but the config.
 */
export function registerOriginGuard(config: RuntimeVendureConfig, options: ResolvedOptions): void {
  if (options.guardMode === 'off') return;
  if (originGuardWarning(config.apiOptions.shopApiPath, options)) return;
  const existing = config.apiOptions.middleware ?? [];
  if (existing.some((m) => (m.handler as unknown as Record<symbol, unknown>)[GUARD_MARK])) return;
  const handler = Object.assign(
    createOriginGuardMiddleware({
      mode: options.guardMode,
      keys: options.signingKeys,
      bypassToken: options.bypassToken,
      maxBodySize: options.maxBodySize,
    }),
    { [GUARD_MARK]: true },
  );
  config.apiOptions.middleware = [
    { route: routeOf(config.apiOptions.shopApiPath), beforeListen: true, handler },
    ...existing,
  ];
}

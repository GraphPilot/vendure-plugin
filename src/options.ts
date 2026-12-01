import {
  DEFAULT_API_BASE_URL,
  DEFAULT_BUFFER_TIME_MS,
  DEFAULT_EXPORT_DIR,
  DEFAULT_MAX_AGE,
  DEFAULT_MAX_BUFFER_WAIT_MS,
  DEFAULT_MAX_BODY_SIZE,
  DEFAULT_SEARCH_REPURGE_DELAY_MS,
  DEFAULT_SWR,
} from './constants';
import { defaultPurgeRules } from './purge/default-purge-rules';
import type { PurgeRule } from './purge/purge-rule';

export type PurgeMode = 'send' | 'log-only';
export type GuardMode = 'off' | 'shadow' | 'enforce';

export interface CacheOptions {
  defaults?: { maxAge: number; swr: number };
  overrides?: Record<string, { maxAge: number; swr?: number }>;
  release?: string[];
  /**
   * Channel tokens the edge caches. Requests with another token (query parameter or header)
   * bypass the GraphPilot cache. Empty: every token gets its own cache variant.
   */
  channels?: string[];
  /** Values of the `languageCode` query parameter the edge caches; others bypass the cache. */
  languages?: string[];
  /** Values of the `currencyCode` query parameter the edge caches; others bypass the cache. */
  currencies?: string[];
  allowCustomPricing?: boolean;
}

export interface GraphPilotPluginOptions {
  /**
   * The GraphPilot service's slug: the first part of its hostname, `shop-api` in
   * `https://shop-api.k7m2qp.graphpilot.cloud`. Without it, purges are logged, not sent.
   */
  serviceId?: string;
  apiKey?: string;
  signingKey?: string | string[];
  requireSignature?: boolean;
  /**
   * Requests carrying this value in the `x-graphpilot-bypass-token` header pass the origin guard
   * unsigned, for server-side calls that go straight to Vendure. Empty means disabled.
   */
  bypassToken?: string;
  /**
   * Largest JSON or form body the origin guard reads on the Shop API, in bytes or as a
   * body-parser size string such as `'1mb'`. Default `'100kb'`, NestJS's default.
   */
  maxBodySize?: string | number;
  logOnly?: boolean;
  purgeRules?: PurgeRule<any>[];
  bufferTimeMs?: number;
  /**
   * Longest time a rule holds its first buffered event, in milliseconds, so a steady stream of
   * events cannot postpone a purge forever. Default `10000`.
   */
  maxBufferWaitMs?: number;
  searchRepurgeDelayMs?: number;
  apiBaseUrl?: string;
  exportDir?: string;
  /**
   * Compare the running Shop API with the last exported `gpilot.toml` at startup and warn when
   * they differ. Default `true`. Set `false` to skip the check, for example in containers that
   * do not ship `gpilot.toml`.
   */
  driftCheck?: boolean;
  cache?: CacheOptions;
}

export interface ResolvedOptions {
  serviceId?: string;
  apiKey?: string;
  signingKeys: string[];
  requireSignature: boolean;
  bypassToken?: string;
  /** In bytes. */
  maxBodySize: number;
  purgeRules: PurgeRule<any>[];
  bufferTimeMs: number;
  maxBufferWaitMs: number;
  searchRepurgeDelayMs: number;
  apiBaseUrl: string;
  exportDir: string;
  driftCheck: boolean;
  cache: Required<Pick<CacheOptions, 'defaults' | 'overrides' | 'allowCustomPricing'>> &
    CacheOptions;
  purgeMode: PurgeMode;
  guardMode: GuardMode;
  warnings: string[];
}

const SIZE_UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** Parses a size like body-parser does (`'100kb'`, `'1mb'`, 1024 based) into bytes. */
function parseMaxBodySize(value: string | number): number {
  let bytes = Number.NaN;
  if (typeof value === 'number') {
    bytes = value;
  } else {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(value);
    if (match) bytes = Math.floor(Number(match[1]) * SIZE_UNITS[(match[2] ?? 'b').toLowerCase()]);
  }
  if (!Number.isFinite(bytes) || bytes <= 0) {
    throw new Error(
      `GraphPilotPlugin: maxBodySize ${JSON.stringify(value)} is not a valid size. ` +
        "Use a positive number of bytes or a string such as '100kb' or '1mb'.",
    );
  }
  return bytes;
}

export function resolveOptions(input: GraphPilotPluginOptions): ResolvedOptions {
  const warnings: string[] = [];

  const signingKeys =
    input.signingKey === undefined
      ? []
      : (Array.isArray(input.signingKey) ? input.signingKey : [input.signingKey]).filter(
          (k) => k.length > 0,
        );
  const requireSignature = input.requireSignature === true;

  if (requireSignature && signingKeys.length === 0) {
    throw new Error(
      'GraphPilotPlugin: requireSignature is true but no signingKey is configured. ' +
        'Set signingKey (or GRAPHPILOT_SIGNING_KEY) or disable requireSignature.',
    );
  }

  let purgeMode: PurgeMode = 'send';
  if (!input.apiKey || !input.serviceId) {
    purgeMode = 'log-only';
    warnings.push(
      'GraphPilot purges are logged, not sent: serviceId and apiKey are both required to send purges.',
    );
  } else if (input.logOnly === true) {
    purgeMode = 'log-only';
  }

  let guardMode: GuardMode;
  if (signingKeys.length === 0) {
    guardMode = 'off';
    warnings.push(
      'GraphPilot origin guard is off: no signingKey is configured, so requests are not checked for a GraphPilot signature.',
    );
  } else {
    guardMode = requireSignature ? 'enforce' : 'shadow';
  }

  return {
    serviceId: input.serviceId,
    apiKey: input.apiKey,
    signingKeys,
    requireSignature,
    bypassToken: input.bypassToken ? input.bypassToken : undefined,
    maxBodySize: parseMaxBodySize(input.maxBodySize ?? DEFAULT_MAX_BODY_SIZE),
    purgeRules: input.purgeRules ?? defaultPurgeRules,
    bufferTimeMs: input.bufferTimeMs ?? DEFAULT_BUFFER_TIME_MS,
    maxBufferWaitMs: input.maxBufferWaitMs ?? DEFAULT_MAX_BUFFER_WAIT_MS,
    searchRepurgeDelayMs: input.searchRepurgeDelayMs ?? DEFAULT_SEARCH_REPURGE_DELAY_MS,
    apiBaseUrl: input.apiBaseUrl ?? DEFAULT_API_BASE_URL,
    exportDir: input.exportDir ?? DEFAULT_EXPORT_DIR,
    driftCheck: input.driftCheck ?? true,
    cache: {
      ...input.cache,
      defaults: input.cache?.defaults ?? { maxAge: DEFAULT_MAX_AGE, swr: DEFAULT_SWR },
      overrides: input.cache?.overrides ?? {},
      allowCustomPricing: input.cache?.allowCustomPricing ?? false,
    },
    purgeMode,
    guardMode,
    warnings,
  };
}

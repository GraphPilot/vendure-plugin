import { Logger, PLUGIN_METADATA } from '@vendure/core';
import type { RuntimeVendureConfig } from '@vendure/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRAPHPILOT_OPTIONS } from '../src/constants';
import { GraphPilotPlugin } from '../src/graphpilot.plugin';
import type { ResolvedOptions } from '../src/options';

type Configure = (config: RuntimeVendureConfig) => RuntimeVendureConfig;

const configure = (config: RuntimeVendureConfig) =>
  (Reflect.getMetadata(PLUGIN_METADATA.CONFIGURATION, GraphPilotPlugin) as Configure)(config);

const optionsProvider = () =>
  (Reflect.getMetadata('providers', GraphPilotPlugin) as any[])
    .find((p) => p?.provide === GRAPHPILOT_OPTIONS)
    .useFactory() as ResolvedOptions;

function config(shopApiPath = 'shop-api') {
  return {
    apiOptions: {
      shopApiPath,
      adminApiPath: 'admin-api',
      channelTokenKey: 'vendure-token',
      middleware: [],
      apolloServerPlugins: [],
    },
  } as unknown as RuntimeVendureConfig;
}

function plugin(shopApiPath = 'shop-api') {
  return new GraphPilotPlugin(
    optionsProvider(),
    { apiOptions: { shopApiPath } } as any,
    { isWorker: true } as any,
  );
}

describe('GraphPilotPlugin without init()', () => {
  afterEach(() => vi.restoreAllMocks());

  it('runs configuration, provides default options and boots without crashing', () => {
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    expect(() => configure(config())).not.toThrow();
    const options = optionsProvider();
    expect(options).toBeDefined();
    expect(options.purgeMode).toBe('log-only');
    expect(options.guardMode).toBe('off');
    expect(() => plugin().onApplicationBootstrap()).not.toThrow();
  });
});

describe('GraphPilotPlugin origin guard warning', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns once at bootstrap for a root Shop API path, even if configuration ran twice', () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    GraphPilotPlugin.init({ signingKey: 'k' });
    const c = config('/');
    configure(c);
    configure(c);
    expect(GraphPilotPlugin.resolvedOptions.warnings.join('\n')).not.toContain('not active');
    plugin('/').onApplicationBootstrap();
    const notActive = warn.mock.calls.filter((call) => String(call[0]).includes('not active'));
    expect(notActive).toHaveLength(1);
  });

  it('mounts the guard once when configuration runs twice on the same config', () => {
    GraphPilotPlugin.init({ signingKey: 'k' });
    const c = config('shop-api');
    configure(c);
    configure(c);
    // the duplicate parameter check first, then the guard
    expect(c.apiOptions.middleware).toHaveLength(2);
    expect(c.apiOptions.apolloServerPlugins).toHaveLength(1);
  });

  it('mounts the duplicate parameter check even with the guard off', () => {
    GraphPilotPlugin.init({});
    const c = config('shop-api');
    configure(c);
    expect(c.apiOptions.middleware).toHaveLength(1);
    expect(c.apiOptions.middleware[0]).toMatchObject({ route: '/shop-api', beforeListen: true });
  });
});

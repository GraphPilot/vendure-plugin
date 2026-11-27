import { Inject } from '@nestjs/common';
import { Logger, PluginCommonModule, VendurePlugin } from '@vendure/core';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { GRAPHPILOT_OPTIONS, LOGGER_CTX } from './constants';
import { createOriginGuardMiddleware } from './guard/origin-guard.middleware';
import { PurgeService } from './purge/purge.service';
import { createTaggingPlugin } from './tagging/tagging.apollo-plugin';
import { GraphPilotPluginOptions, ResolvedOptions, resolveOptions } from './options';

@VendurePlugin({
  imports: [PluginCommonModule],
  providers: [
    {
      provide: GRAPHPILOT_OPTIONS,
      useFactory: () => GraphPilotPlugin.resolvedOptions,
    },
    PurgeService,
  ],
  configuration: (config) => {
    config.apiOptions.apolloServerPlugins = [
      ...(config.apiOptions.apolloServerPlugins ?? []),
      createTaggingPlugin(() => config.apiOptions.shopApiPath),
    ];
    const options = GraphPilotPlugin.resolvedOptions;
    if (options && options.guardMode !== 'off') {
      // `beforeListen` mounts it on Express before NestJS registers its global body parsers,
      // so the guard reads the raw body bytes first. Prepended so it also runs before any
      // other early middleware that might consume the body.
      config.apiOptions.middleware = [
        {
          route: '/' + config.apiOptions.shopApiPath.replace(/^\/+|\/+$/g, ''),
          beforeListen: true,
          handler: createOriginGuardMiddleware({
            mode: options.guardMode,
            keys: options.signingKeys,
            bypassPaths: options.bypassPaths,
          }),
        },
        ...(config.apiOptions.middleware ?? []),
      ];
    }
    return config;
  },
  compatibility: '^3.6.0',
})
export class GraphPilotPlugin implements OnApplicationBootstrap {
  static resolvedOptions: ResolvedOptions;

  constructor(@Inject(GRAPHPILOT_OPTIONS) private readonly options: ResolvedOptions) {}

  static init(options: GraphPilotPluginOptions = {}): typeof GraphPilotPlugin {
    this.resolvedOptions = resolveOptions(options);
    return this;
  }

  onApplicationBootstrap(): void {
    for (const warning of this.options.warnings) {
      Logger.warn(warning, LOGGER_CTX);
    }
  }
}

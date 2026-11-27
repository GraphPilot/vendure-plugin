import { Inject } from '@nestjs/common';
import {
  ConfigService,
  Logger,
  PluginCommonModule,
  ProcessContext,
  VendurePlugin,
} from '@vendure/core';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { GRAPHPILOT_OPTIONS, LOGGER_CTX } from './constants';
import { driftCheckLog, shouldRunDriftCheck } from './drift/run-drift-check';
import { registerDuplicateParameterCheck } from './guard/duplicate-parameter.middleware';
import { originGuardWarning, registerOriginGuard } from './guard/register-origin-guard';
import { PurgeService } from './purge/purge.service';
import { createTaggingPlugin, isTaggingPlugin } from './tagging/tagging.apollo-plugin';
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
    const plugins = config.apiOptions.apolloServerPlugins ?? [];
    if (!plugins.some(isTaggingPlugin)) {
      config.apiOptions.apolloServerPlugins = [
        ...plugins,
        createTaggingPlugin(() => config.apiOptions.shopApiPath),
      ];
    }
    registerOriginGuard(config, GraphPilotPlugin.resolvedOptions);
    // Registered last, so it is prepended before the guard and runs first.
    registerDuplicateParameterCheck(config);
    return config;
  },
  compatibility: '^3.6.0',
})
export class GraphPilotPlugin implements OnApplicationBootstrap {
  /** Set by `init()`; without it the plugin runs with the defaults (log-only, guard off). */
  static resolvedOptions: ResolvedOptions = resolveOptions({});

  /** The drift check started at bootstrap; settles once it logged its warning, if any. */
  driftCheck: Promise<void> = Promise.resolve();

  constructor(
    @Inject(GRAPHPILOT_OPTIONS) private readonly options: ResolvedOptions,
    private readonly configService: ConfigService,
    private readonly processContext: ProcessContext,
  ) {}

  static init(options: GraphPilotPluginOptions = {}): typeof GraphPilotPlugin {
    this.resolvedOptions = resolveOptions(options);
    return this;
  }

  onApplicationBootstrap(): void {
    const guardWarning = originGuardWarning(
      this.configService.apiOptions.shopApiPath,
      this.options,
    );
    for (const warning of [...this.options.warnings, ...(guardWarning ? [guardWarning] : [])]) {
      Logger.warn(warning, LOGGER_CTX);
    }
    if (!shouldRunDriftCheck(this.options, this.processContext.isWorker)) return;
    // Not awaited: building the schema must not delay startup. It never rejects.
    this.driftCheck = driftCheckLog(this.configService, this.options).then((log) => {
      if (!log) return;
      if (log.level === 'warn') Logger.warn(log.message, LOGGER_CTX);
      else Logger.info(log.message, LOGGER_CTX);
    });
  }
}

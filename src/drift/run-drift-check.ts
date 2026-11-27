import { GraphQLTypesLoader } from '@nestjs/graphql';
import {
  getFinalVendureSchema,
  Logger,
  VENDURE_SHOP_API_TYPE_PATHS,
  type RuntimeVendureConfig,
} from '@vendure/core';
import path from 'node:path';
import { LOGGER_CTX } from '../constants';
import { computeExportHash } from '../export/compute-export-hash';
import type { ResolvedOptions } from '../options';
import { checkDrift, driftWarning } from './drift-check';

/** Where the last export put `gpilot.toml`, resolved from the process working directory. */
export function exportedTomlPath(options: ResolvedOptions, cwd: string = process.cwd()): string {
  return path.resolve(cwd, options.exportDir, 'gpilot.toml');
}

/** The check runs in the server process only (the worker would repeat it) and unless switched off. */
export function shouldRunDriftCheck(options: ResolvedOptions, isWorker: boolean): boolean {
  return options.driftCheck && !isWorker;
}

export interface DriftLog {
  /** `warn` for drift; `info` when there is no export to compare with. */
  level: 'warn' | 'info';
  message: string;
}

/**
 * Builds the Shop API schema from the running config the way Vendure does for its own Shop API
 * (`getFinalVendureSchema` on the final config), hashes it with the same function `export` uses
 * and compares with `gpilot.toml`. Returns what to log, if anything. Never throws.
 */
export async function driftCheckLog(
  config: RuntimeVendureConfig,
  options: ResolvedOptions,
  cwd?: string,
): Promise<DriftLog | undefined> {
  try {
    const schema = await getFinalVendureSchema({
      config,
      typePaths: VENDURE_SHOP_API_TYPE_PATHS,
      typesLoader: new GraphQLTypesLoader(),
      apiType: 'shop',
    });
    const tomlPath = exportedTomlPath(options, cwd);
    const result = checkDrift(computeExportHash(schema, options, config), tomlPath);
    const message = driftWarning(result, tomlPath);
    if (!message) return undefined;
    return { level: result.status === 'drift' ? 'warn' : 'info', message };
  } catch (e) {
    Logger.verbose(
      `GraphPilot drift check skipped: ${e instanceof Error ? e.message : String(e)}`,
      LOGGER_CTX,
    );
    return undefined;
  }
}

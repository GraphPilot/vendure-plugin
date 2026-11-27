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

/**
 * Builds the Shop API schema from the running config the way Vendure does for its own Shop API
 * (`getFinalVendureSchema` on the final config), hashes it with the same function `export` uses
 * and compares with `gpilot.toml`. Returns the warning to log, if any. Never throws.
 */
export async function driftCheckWarning(
  config: RuntimeVendureConfig,
  options: ResolvedOptions,
  cwd?: string,
): Promise<string | undefined> {
  try {
    const schema = await getFinalVendureSchema({
      config,
      typePaths: VENDURE_SHOP_API_TYPE_PATHS,
      typesLoader: new GraphQLTypesLoader(),
      apiType: 'shop',
    });
    const tomlPath = exportedTomlPath(options, cwd);
    const hash = computeExportHash(schema, options, config);
    return driftWarning(checkDrift(hash, tomlPath), tomlPath);
  } catch (e) {
    Logger.verbose(
      `GraphPilot drift check skipped: ${e instanceof Error ? e.message : String(e)}`,
      LOGGER_CTX,
    );
    return undefined;
  }
}

import { GraphQLTypesLoader } from '@nestjs/graphql';
import {
  defaultConfig,
  getFinalVendureSchema,
  mergeConfig,
  runPluginConfigurations,
  VENDURE_SHOP_API_TYPE_PATHS,
  type RuntimeVendureConfig,
  type VendureConfig,
} from '@vendure/core';
import type { GraphQLSchema } from 'graphql';
import fs from 'node:fs';
import path from 'node:path';
import { resolveOptions, type ResolvedOptions } from '../options';
import { detectVendureFacts, type VendureFacts } from './vendure-facts';

export interface ShopSchemas {
  /** The merged runtime config, after plugin `configuration` functions ran. */
  config: RuntimeVendureConfig;
  /** The final Shop API schema: core, plugin API extensions and custom fields. */
  schema: GraphQLSchema;
  /** The same config without plugins and custom fields: the baseline for plugin-field detection. */
  coreSchema: GraphQLSchema;
}

export interface LoadedVendure {
  config: RuntimeVendureConfig;
  shopSchema: GraphQLSchema;
  coreSchema: GraphQLSchema;
  facts: VendureFacts;
}

async function build(userConfig: Partial<VendureConfig>): Promise<{
  config: RuntimeVendureConfig;
  schema: GraphQLSchema;
}> {
  // The steps of `vendure schema` in @vendure/cli: merge defaults, run plugin configurations,
  // build the schema from type paths. No database, no NestJS app. Unlike the CLI, this does not
  // use Vendure's global config (`setConfig`), so several configs can be built in one process.
  const config = await runPluginConfigurations(mergeConfig(defaultConfig, userConfig));
  const schema = await getFinalVendureSchema({
    config,
    typePaths: VENDURE_SHOP_API_TYPE_PATHS,
    typesLoader: new GraphQLTypesLoader(),
    apiType: 'shop',
  });
  return { config, schema };
}

/** Builds the Shop API schema, and the core schema without plugins and custom fields. */
export async function buildShopSchemas(userConfig: Partial<VendureConfig>): Promise<ShopSchemas> {
  const { config, schema } = await build(userConfig);
  const { schema: coreSchema } = await build({ ...userConfig, plugins: [], customFields: {} });
  return { config, schema, coreSchema };
}

/** Loads a Vendure config file and builds its Shop API schemas, without a database. */
export async function loadVendure(configPath: string): Promise<LoadedVendure> {
  const userConfig = await loadVendureConfigFile(configPath);
  const { config, schema, coreSchema } = await buildShopSchemas(userConfig);
  return { config, shopSchema: schema, coreSchema, facts: detectVendureFacts(config) };
}

/** The plugin class of a `config.plugins` entry: the class itself or the `module` of a dynamic module. */
export function pluginConstructor(entry: unknown): Function | undefined {
  const candidate =
    typeof entry === 'function'
      ? entry
      : entry && typeof entry === 'object' && 'module' in entry
        ? (entry as { module: unknown }).module
        : undefined;
  return typeof candidate === 'function' ? candidate : undefined;
}

/**
 * The GraphPilot options of the `GraphPilotPlugin` entry in `config.plugins`, or `undefined`
 * without one. Matched by class name and its static `resolvedOptions`, because the merchant's
 * config may load another copy of this package than the CLI runs from.
 */
export function findGraphPilotOptions(
  config: Pick<VendureConfig, 'plugins'>,
): ResolvedOptions | undefined {
  for (const entry of config.plugins ?? []) {
    const candidate = pluginConstructor(entry);
    if (candidate && candidate.name === 'GraphPilotPlugin') {
      const resolved = (candidate as { resolvedOptions?: ResolvedOptions }).resolvedOptions;
      return resolved ?? resolveOptions({});
    }
  }
  return undefined;
}

/**
 * Loads the merchant's Vendure config file the way @vendure/cli does: `.env` from the working
 * directory, a TypeScript file through ts-node (`transpileOnly`, `module: NodeNext`) with the
 * nearest `tsconfig.json`, and `tsconfig-paths` when the project has it. ts-node, tsx and
 * tsconfig-paths are resolved from the merchant's project. The config is the export named
 * `config`, the default export, or the first export that looks like a VendureConfig.
 */
export async function loadVendureConfigFile(configPath: string): Promise<VendureConfig> {
  const file = path.resolve(configPath);
  if (!fs.existsSync(file)) {
    throw new Error(`Vendure config file not found: ${file}`);
  }
  loadDotEnv(process.cwd());
  if (/\.[cm]?tsx?$/.test(file)) registerTypeScript(file);

  const mod = require(file) as Record<string, unknown>;
  const config = pickConfig(mod);
  if (!config) {
    throw new Error(
      `${file} exports no VendureConfig. Export it as \`export const config: VendureConfig = { ... }\`.`,
    );
  }
  return config;
}

function loadDotEnv(dir: string): void {
  const envFile = path.join(dir, '.env');
  const loadEnvFile = (process as { loadEnvFile?: (file: string) => void }).loadEnvFile;
  if (typeof loadEnvFile === 'function' && fs.existsSync(envFile)) {
    // Does not override variables that are already set, like dotenv.
    loadEnvFile(envFile);
  }
}

function looksLikeConfig(value: unknown): value is VendureConfig {
  return (
    value !== null &&
    typeof value === 'object' &&
    ('apiOptions' in value || 'dbConnectionOptions' in value || 'plugins' in value)
  );
}

function pickConfig(mod: Record<string, unknown>): VendureConfig | undefined {
  if (looksLikeConfig(mod.config)) return mod.config;
  if (looksLikeConfig(mod.default)) return mod.default;
  return Object.values(mod).find(looksLikeConfig);
}

const TS_NODE_INSTANCE = Symbol.for('ts-node.register.instance');

function registerTypeScript(file: string): void {
  if ((process as unknown as Record<symbol, unknown>)[TS_NODE_INSTANCE]) return;
  const searchPaths = [path.dirname(file), process.cwd()];
  const tsconfig = findNearestTsConfig(file);

  const tsNode = resolveFrom('ts-node', searchPaths);
  if (tsNode) {
    require(tsNode).register({
      project: tsconfig,
      transpileOnly: true,
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' },
    });
  } else {
    const tsx = resolveFrom('tsx/cjs/api', searchPaths);
    if (!tsx) {
      throw new Error(
        `Loading ${path.basename(file)} needs ts-node (the loader Vendure's own CLI uses) or tsx in your project. ` +
          'Install ts-node as a dev dependency, or pass a compiled .js config with --config.',
      );
    }
    require(tsx).register();
  }

  const tsconfigPaths = tsconfig ? resolveFrom('tsconfig-paths', searchPaths) : undefined;
  if (tsconfig && tsconfigPaths) {
    const lib = require(tsconfigPaths);
    const loaded = lib.loadConfig(path.dirname(tsconfig));
    if (loaded.resultType === 'success' && Object.keys(loaded.paths ?? {}).length > 0) {
      lib.register({ baseUrl: loaded.absoluteBaseUrl, paths: loaded.paths });
    }
  }
}

function resolveFrom(request: string, paths: string[]): string | undefined {
  try {
    return require.resolve(request, { paths });
  } catch {
    return undefined;
  }
}

function findNearestTsConfig(file: string): string | undefined {
  let dir = path.dirname(file);
  for (;;) {
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

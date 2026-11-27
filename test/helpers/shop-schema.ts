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

export interface ShopSchemas {
  /** The merged runtime config, after plugin `configuration` functions ran. */
  config: RuntimeVendureConfig;
  /** The final Shop API schema: core, plugin API extensions and custom fields. */
  schema: GraphQLSchema;
  /** The same config without plugins and custom fields: the baseline for plugin-field detection. */
  coreSchema: GraphQLSchema;
}

async function build(userConfig: Partial<VendureConfig>): Promise<{
  config: RuntimeVendureConfig;
  schema: GraphQLSchema;
}> {
  // Same steps as Vendure's own schema generators: merge defaults, run plugin configurations,
  // build the schema from type paths. No database, no NestJS app.
  const config = await runPluginConfigurations(mergeConfig(defaultConfig, userConfig));
  const schema = await getFinalVendureSchema({
    config,
    typePaths: VENDURE_SHOP_API_TYPE_PATHS,
    typesLoader: new GraphQLTypesLoader(),
    apiType: 'shop',
  });
  return { config, schema };
}

export async function buildShopSchemas(userConfig: Partial<VendureConfig>): Promise<ShopSchemas> {
  const { config, schema } = await build(userConfig);
  const { schema: coreSchema } = await build({ ...userConfig, plugins: [], customFields: {} });
  return { config, schema, coreSchema };
}

import { DefaultSearchPlugin, type VendureConfig } from '@vendure/core';
import { GraphPilotPlugin } from '../../src';

/**
 * A minimal merchant config for `vendure-graphpilot export`. The export never connects to the
 * database, so the connection options only have to type-check.
 */
export const config: VendureConfig = {
  apiOptions: { port: 3000, shopApiPath: 'shop-api', adminApiPath: 'admin-api' },
  authOptions: { tokenMethod: ['bearer', 'cookie'] },
  dbConnectionOptions: { type: 'better-sqlite3', database: ':memory:', synchronize: false },
  paymentOptions: { paymentMethodHandlers: [] },
  customFields: {
    Product: [{ name: 'warrantyMonths', type: 'int' }],
  },
  plugins: [
    DefaultSearchPlugin.init({ indexStockStatus: true }),
    GraphPilotPlugin.init({ cache: { languages: ['en', 'de'] } }),
  ],
};

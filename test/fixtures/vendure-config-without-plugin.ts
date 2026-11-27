import type { VendureConfig } from '@vendure/core';

export const config: VendureConfig = {
  apiOptions: { port: 3000 },
  authOptions: { tokenMethod: 'bearer' },
  dbConnectionOptions: { type: 'better-sqlite3', database: ':memory:' },
  paymentOptions: { paymentMethodHandlers: [] },
  plugins: [],
};

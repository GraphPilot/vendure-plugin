import { mergeConfig } from '@vendure/core';
import type { InitialData, VendureConfig } from '@vendure/core';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { createTestEnvironment, registerInitializer, testConfig } from '@vendure/testing';
import type { TestDbInitializer } from '@vendure/testing';
import fs from 'node:fs';
import path from 'node:path';
import type { BetterSqlite3ConnectionOptions } from 'typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions';

/** Sqlite initializer backed by a file per suite, populated once and reused. */
class SqliteInitializer implements TestDbInitializer<BetterSqlite3ConnectionOptions> {
  private dbFilePath = '';
  private connectionOptions!: BetterSqlite3ConnectionOptions;

  constructor(private readonly dataDir: string) {}

  async init(testFileName: string, connectionOptions: BetterSqlite3ConnectionOptions) {
    this.dbFilePath = path.join(this.dataDir, `${path.basename(testFileName)}.sqlite`);
    this.connectionOptions = connectionOptions;
    (connectionOptions as { database: string }).database = this.dbFilePath;
    return connectionOptions;
  }

  async populate(populateFn: () => Promise<void>) {
    if (!fs.existsSync(this.dbFilePath)) {
      fs.mkdirSync(path.dirname(this.dbFilePath), { recursive: true });
      this.setSynchronize(true);
      await populateFn();
      this.setSynchronize(false);
    }
  }

  private setSynchronize(value: boolean) {
    (this.connectionOptions as { synchronize?: boolean }).synchronize = value;
  }

  destroy() {
    return undefined;
  }
}

registerInitializer('better-sqlite3', new SqliteInitializer(path.join(__dirname, '__data__')));

export const initialData: InitialData = {
  defaultLanguage: LanguageCode.en,
  defaultZone: 'Europe',
  countries: [{ code: 'DE', name: 'Germany', zone: 'Europe' }],
  taxRates: [{ name: 'Standard Tax', percentage: 20 }],
  shippingMethods: [{ name: 'Standard Shipping', price: 500, taxRate: 20 }],
  paymentMethods: [],
  collections: [{ name: 'Electronics', filters: [] }],
};

export const productsCsvPath = path.join(__dirname, 'fixtures', 'products.csv');

export function createEnv(
  plugins: NonNullable<VendureConfig['plugins']>,
  apiOptions: Partial<VendureConfig['apiOptions']> = {},
  extra: Partial<VendureConfig> = {},
) {
  const config = mergeConfig(testConfig, {
    dbConnectionOptions: { type: 'better-sqlite3', database: '' } as any,
    plugins,
    apiOptions,
    ...extra,
  });
  return createTestEnvironment(config);
}

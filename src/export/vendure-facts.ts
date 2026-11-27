import {
  AddressBasedTaxZoneStrategy,
  defaultConfig,
  DefaultTaxZoneStrategy,
  type RuntimeVendureConfig,
} from '@vendure/core';

// Not exported by @vendure/core; the default config holds an instance.
const DefaultProductVariantPriceCalculationStrategy =
  defaultConfig.catalogOptions.productVariantPriceCalculationStrategy.constructor;

/** Facts about the Vendure setup that change what the export may cache. */
export interface VendureFacts {
  /** `taxOptions.taxZoneStrategy` is neither the default nor `AddressBasedTaxZoneStrategy`. */
  customTaxZoneStrategy: boolean;
  /** `catalogOptions.productVariantPriceCalculationStrategy` is not the default. */
  customPriceStrategy: boolean;
}

/**
 * Reads the facts from a merged runtime config. Compares constructors exactly, so a subclass of a
 * default strategy counts as custom: it may compute prices per customer.
 */
export function detectVendureFacts(config: RuntimeVendureConfig): VendureFacts {
  const taxZone = config.taxOptions.taxZoneStrategy?.constructor;
  const price = config.catalogOptions.productVariantPriceCalculationStrategy?.constructor;
  return {
    customTaxZoneStrategy:
      taxZone !== undefined &&
      taxZone !== DefaultTaxZoneStrategy &&
      taxZone !== AddressBasedTaxZoneStrategy,
    customPriceStrategy:
      price !== undefined && price !== DefaultProductVariantPriceCalculationStrategy,
  };
}

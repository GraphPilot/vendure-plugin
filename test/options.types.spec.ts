import { ProductEvent } from '@vendure/core';
import { expect, it } from 'vitest';
import type { GraphPilotPluginOptions } from '../src/options';
import { PurgeRule } from '../src/purge/purge-rule';

// Compile-time check (covered by `npm run lint`): typed custom rules must be assignable.
it('accepts a typed PurgeRule<ProductEvent> in options', () => {
  const options: GraphPilotPluginOptions = {
    purgeRules: [
      new PurgeRule({
        eventType: ProductEvent,
        handler: (events) => [
          { keys: events.map((e) => `Product:id:${e.product.id}`), soft: true, search: false },
        ],
      }),
    ],
  };
  expect(options.purgeRules).toHaveLength(1);
});

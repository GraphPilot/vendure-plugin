import { gql } from 'graphql-tag';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { PurgeService } from '../src/purge/purge.service';
import { createFakeGraphPilotApi } from '../src/testing';
import type { FakeGraphPilotApi } from '../src/testing';
import { createEnv, initialData, productsCsvPath } from './setup';

const UPDATE_PRODUCT = gql`
  mutation UpdateProduct($id: ID!, $enabled: Boolean!) {
    updateProduct(input: { id: $id, enabled: $enabled }) {
      id
      enabled
    }
  }
`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, timeoutMs = 5000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await wait(25);
  }
}

describe('purge on Vendure events', () => {
  let fake: FakeGraphPilotApi;
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    fake = await createFakeGraphPilotApi();
    env = createEnv([
      GraphPilotPlugin.init({
        serviceId: 'svc-1',
        apiKey: 'test-key',
        apiBaseUrl: fake.url,
        bufferTimeMs: 100,
        searchRepurgeDelayMs: 300,
      }),
    ]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
    await env.adminClient.asSuperAdmin();
  }, 120_000);

  afterAll(async () => {
    await env.server.destroy();
    await fake.close();
  });

  beforeEach(async () => {
    // let timers from the previous test settle, then start clean
    await wait(500);
    fake.purges.length = 0;
    fake.respondWith(200);
  });

  it('purges the updated product softly with the bearer key', async () => {
    await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_1', enabled: false });
    await until(() => fake.purges.length >= 1);
    expect(fake.purges).toHaveLength(1);
    expect(fake.purges[0].keys).toContain('Product:id:1');
    expect(fake.purges[0].soft).toBe(true);
    expect(fake.purges[0].serviceId).toBe('svc-1');
    expect(fake.purges[0].authorization).toBe('Bearer test-key');
  });

  it('merges two updates within the buffer window into one call', async () => {
    await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_1', enabled: true });
    await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_2', enabled: true });
    await until(() => fake.purges.length >= 1);
    await wait(150);
    expect(fake.purges).toHaveLength(1);
    expect(fake.purges[0].keys).toEqual(expect.arrayContaining(['Product:id:1', 'Product:id:2']));
  });

  it('re-purges search keys only after the search delay', async () => {
    await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_1', enabled: false });
    await until(() => fake.purges.length >= 2);
    expect(fake.purges).toHaveLength(2);
    const second = fake.purges[1];
    expect(second.soft).toBe(true);
    expect(second.keys).toContain('SearchResult:productId:1');
    expect(second.keys).not.toContain('Product:id:1');
  });

  it('flushForTests sends buffered purges and the search re-purge immediately', async () => {
    await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_2', enabled: false });
    await env.server.app.get(PurgeService).flushForTests();
    expect(fake.purges).toHaveLength(2);
    expect(fake.purges[1].keys).toContain('SearchResult:productId:2');
  });

  it('still saves when GraphPilot answers 500', async () => {
    fake.respondWith(500);
    const result = await env.adminClient.query(UPDATE_PRODUCT, { id: 'T_1', enabled: true });
    expect(result.updateProduct).toMatchObject({ id: 'T_1', enabled: true });
  });
});

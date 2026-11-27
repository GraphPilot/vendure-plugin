import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { createFakeGraphPilotApi } from '../src/testing';
import type { FakeGraphPilotApi } from '../src/testing';
import { createEnv, initialData, productsCsvPath } from './setup';

const QUERY = `{ search(input: { collectionSlug: "electronics", groupByProduct: true }) { totalItems } }`;

describe('runtime dependency tags', () => {
  let fake: FakeGraphPilotApi;
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    fake = await createFakeGraphPilotApi();
    env = createEnv([
      GraphPilotPlugin.init({ serviceId: 'svc-1', apiKey: 'test-key', apiBaseUrl: fake.url }),
    ]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
    await env.adminClient.asSuperAdmin();
  }, 120_000);

  afterAll(async () => {
    await env.server.destroy();
    await fake.close();
  });

  const post = (client: typeof env.shopClient, api: 'shop-api' | 'admin-api', query: string) =>
    client.fetch(`http://localhost:3050/${api}`, {
      method: 'POST',
      body: JSON.stringify({ query }),
    });

  it('tags a Shop API search query', async () => {
    const res = await post(env.shopClient, 'shop-api', QUERY);
    expect(res.status).toBe(200);
    expect(res.headers.get('surrogate-key')).toBe('vc:search vc:collection-slug:electronics');
    // Apollo's own default; this plugin adds no Cache-Control
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not tag a Shop API mutation', async () => {
    const res = await post(
      env.shopClient,
      'shop-api',
      `mutation { addItemToOrder(productVariantId: 1, quantity: 1) { __typename } }`,
    );
    expect(res.headers.get('surrogate-key')).toBeNull();
  });

  it('does not tag the Admin API', async () => {
    const res = await post(env.adminClient, 'admin-api', QUERY);
    expect(res.headers.get('surrogate-key')).toBeNull();
  });
});

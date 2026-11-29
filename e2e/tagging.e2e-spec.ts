import type { ApolloServerPlugin } from '@apollo/server';
import { Query, Resolver } from '@nestjs/graphql';
import { Ctx, PluginCommonModule, RequestContext, VendurePlugin } from '@vendure/core';
import { Kind } from 'graphql';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { createFakeGraphPilotApi } from '../src/testing';
import type { FakeGraphPilotApi } from '../src/testing';
import { createEnv, initialData, productsCsvPath } from './setup';

const QUERY = `{ search(input: { collectionSlug: "electronics", groupByProduct: true }) { totalItems } }`;

/** A merchant resolver that forbids storing its response on the HTTP response. */
@Resolver()
class MerchantNoStoreResolver {
  @Query()
  merchantNoStore(@Ctx() ctx: RequestContext): boolean {
    ctx.req?.res?.setHeader('Cache-Control', 'no-store');
    return true;
  }

  @Query()
  merchantApolloNoStore(): boolean {
    return true;
  }
}

@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
  shopApiExtensions: {
    schema: gql`
      extend type Query {
        merchantNoStore: Boolean!
        merchantApolloNoStore: Boolean!
      }
    `,
    resolvers: [MerchantNoStoreResolver],
  },
})
class MerchantNoStorePlugin {}

/** A merchant Apollo plugin that sets `no-store` on Apollo's response headers. */
const merchantApolloPlugin: ApolloServerPlugin = {
  async requestDidStart() {
    return {
      async didResolveOperation(ctx) {
        const selects = ctx.operation?.selectionSet.selections.some(
          (s) => s.kind === Kind.FIELD && s.name.value === 'merchantApolloNoStore',
        );
        if (selects) ctx.response.http.headers.set('cache-control', 'no-store');
      },
    };
  },
};

describe('runtime dependency tags', () => {
  let fake: FakeGraphPilotApi;
  let env: ReturnType<typeof createEnv>;

  beforeAll(async () => {
    fake = await createFakeGraphPilotApi();
    env = createEnv(
      [
        GraphPilotPlugin.init({ serviceId: 'svc-1', apiKey: 'test-key', apiBaseUrl: fake.url }),
        MerchantNoStorePlugin,
      ],
      { apolloServerPlugins: [merchantApolloPlugin] },
    );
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
    // Apollo's default no-store would make GraphPilot cache nothing
    expect(res.headers.get('cache-control')).toBeNull();
  });

  it('keeps a no-store a merchant resolver set on a Shop API query', async () => {
    const res = await post(env.shopClient, 'shop-api', `{ merchantNoStore }`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps a no-store a merchant Apollo plugin set on a Shop API query', async () => {
    const res = await post(env.shopClient, 'shop-api', `{ merchantApolloNoStore }`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers a search for a non-Latin slug with 200 and an encoded tag', async () => {
    const res = await post(
      env.shopClient,
      'shop-api',
      `{ search(input: { collectionSlug: "日本 a,b" }) { totalItems } }`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('surrogate-key')).toBe(
      'vc:search vc:collection-slug:%E6%97%A5%E6%9C%AC%20a%2Cb',
    );
  });

  it('refuses a repeated languageCode with 400 without a guard configured', async () => {
    const res = await env.shopClient.fetch(
      'http://localhost:3050/shop-api?languageCode=de&languageCode=xx',
      { method: 'POST', body: JSON.stringify({ query: QUERY }) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      errors: [
        {
          message: 'Query parameter languageCode appears more than once',
          extensions: { code: 'GRAPHPILOT_DUPLICATE_PARAMETER', parameter: 'languageCode' },
        },
      ],
    });
    const once = await env.shopClient.fetch('http://localhost:3050/shop-api?languageCode=en', {
      method: 'POST',
      body: JSON.stringify({ query: QUERY }),
    });
    expect(once.status).toBe(200);
  });

  it('refuses more than 1000 query pairs with 400, so a parameter cannot hide behind them', async () => {
    // Express keeps the first 1000 pairs, so Vendure would not see this languageCode while the
    // edge files the response under it.
    const filler = Array.from({ length: 1000 }, (_, i) => `k${i}=1`).join('&');
    const res = await env.shopClient.fetch(
      `http://localhost:3050/shop-api?${filler}&languageCode=de`,
      { method: 'POST', body: JSON.stringify({ query: QUERY }) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      errors: [
        {
          message: 'Query string has more than 1000 parameters',
          extensions: { code: 'GRAPHPILOT_TOO_MANY_PARAMETERS' },
        },
      ],
    });
  });

  it('does not check the Admin API for repeated parameters', async () => {
    const res = await env.adminClient.fetch(
      'http://localhost:3050/admin-api?languageCode=en&languageCode=xx',
      { method: 'POST', body: JSON.stringify({ query: QUERY }) },
    );
    expect(res.status).toBe(200);
  });

  it('does not tag a Shop API mutation', async () => {
    const res = await post(
      env.shopClient,
      'shop-api',
      `mutation { addItemToOrder(productVariantId: 1, quantity: 1) { __typename } }`,
    );
    expect(res.headers.get('surrogate-key')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not tag the Admin API', async () => {
    const res = await post(env.adminClient, 'admin-api', QUERY);
    expect(res.headers.get('surrogate-key')).toBeNull();
    // untouched: whatever Apollo sets
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

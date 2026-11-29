import { gql } from 'graphql-tag';
import { describe, expect, it } from 'vitest';
import { dependencyKeys, MAX_TAG_KEYS } from '../src/tagging/dependency-keys';
import { mergeKeys, isUnderPath } from '../src/tagging/tagging.apollo-plugin';

describe('dependencyKeys', () => {
  it('tags a search by collection slug', () => {
    const q = gql`
      {
        search(input: { collectionSlug: "shoes" }) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(q, {})).toEqual(['vc:search', 'vc:collection-slug:shoes']);
  });

  it('tags collection id and facet value filters, deduplicated', () => {
    const q = gql`
      {
        search(
          input: {
            collectionId: 3
            facetValueFilters: [{ and: 9 }, { or: [10, 11, 9] }]
            facetValueIds: [12]
          }
        ) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(q, {})).toEqual([
      'vc:search',
      'vc:collection:3',
      'vc:facet-value:9',
      'vc:facet-value:10',
      'vc:facet-value:11',
      'vc:facet-value:12',
    ]);
  });

  it('resolves variables like inline literals', () => {
    const q = gql`
      query Q($input: SearchInput!) {
        search(input: $input) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(q, { input: { collectionSlug: 'shoes' } })).toEqual([
      'vc:search',
      'vc:collection-slug:shoes',
    ]);
    const q2 = gql`
      query Q($c: ID, $f: ID) {
        search(input: { collectionId: $c, facetValueFilters: [{ and: $f }] }) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(q2, { c: '3', f: '9' })).toEqual([
      'vc:search',
      'vc:collection:3',
      'vc:facet-value:9',
    ]);
  });

  it('applies a variable default when the variable is not supplied', () => {
    const q = gql`
      query ($slug: String = "shoes") {
        collection(slug: $slug) {
          id
        }
      }
    `;
    expect(dependencyKeys(q, {})).toEqual(['vc:collection-slug:shoes']);
    // A supplied value wins over the default, null included.
    expect(dependencyKeys(q, { slug: 'hats' })).toEqual(['vc:collection-slug:hats']);
    expect(dependencyKeys(q, { slug: null })).toEqual([]);
  });

  it('applies variable defaults inside a search input', () => {
    const whole = gql`
      query ($input: SearchInput! = { collectionId: 4, facetValueIds: [7] }) {
        search(input: $input) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(whole, {})).toEqual(['vc:search', 'vc:collection:4', 'vc:facet-value:7']);
    const nested = gql`
      query ($collection: String = "electronics", $facet: ID = 9) {
        search(input: { collectionSlug: $collection, facetValueFilters: [{ and: $facet }] }) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(nested, {})).toEqual([
      'vc:search',
      'vc:collection-slug:electronics',
      'vc:facet-value:9',
    ]);
  });

  it('tags collection queries by id and slug', () => {
    expect(
      dependencyKeys(
        gql`
          {
            collection(id: 3) {
              productVariants {
                totalItems
              }
            }
          }
        `,
        {},
      ),
    ).toEqual(['vc:collection:3']);
    expect(
      dependencyKeys(
        gql`
          {
            collection(slug: "a") {
              id
            }
          }
        `,
        {},
      ),
    ).toEqual(['vc:collection-slug:a']);
  });

  it('gives no keys for mutations', () => {
    expect(
      dependencyKeys(
        gql`
          mutation {
            addItemToOrder(productVariantId: 1, quantity: 1) {
              __typename
            }
          }
        `,
        {},
      ),
    ).toEqual([]);
  });

  it('gives no keys for __typename-only and introspection queries', () => {
    expect(
      dependencyKeys(
        gql`
          {
            __typename
          }
        `,
        {},
      ),
    ).toEqual([]);
    expect(
      dependencyKeys(
        gql`
          {
            __schema {
              types {
                name
              }
            }
          }
        `,
        {},
      ),
    ).toEqual([]);
  });

  it('handles aliases, fragments and multiple root fields', () => {
    const q = gql`
      query {
        a: search(input: { collectionSlug: "x" }) {
          totalItems
        }
        ...F
        ... on Query {
          collection(id: 2) {
            id
          }
        }
      }
      fragment F on Query {
        b: search(input: { collectionId: 1 }) {
          totalItems
        }
      }
    `;
    expect(dependencyKeys(q, {})).toEqual([
      'vc:search',
      'vc:collection-slug:x',
      'vc:collection:1',
      'vc:collection:2',
    ]);
  });

  it('only counts the operation selected by operationName', () => {
    const q = gql`
      query A {
        search(input: { collectionSlug: "a" }) {
          totalItems
        }
      }
      query B {
        collection(id: 7) {
          id
        }
      }
    `;
    expect(dependencyKeys(q, {}, 'B')).toEqual(['vc:collection:7']);
    expect(dependencyKeys(q, {}, 'Nope')).toEqual([]);
    expect(dependencyKeys(q, {})).toEqual([]);
  });

  describe('values from client input', () => {
    const search = gql`
      query Q($input: SearchInput!) {
        search(input: $input) {
          totalItems
        }
      }
    `;
    const keysFor = (input: Record<string, unknown>) => dependencyKeys(search, { input });

    it.each([
      ['a non-Latin slug', '日本', 'vc:collection-slug:%E6%97%A5%E6%9C%AC'],
      ['a newline', 'a\nb', 'vc:collection-slug:a%0Ab'],
      ['a space', 'a b', 'vc:collection-slug:a%20b'],
      ['a comma', 'a,b', 'vc:collection-slug:a%2Cb'],
      ['a percent sign', '50%', 'vc:collection-slug:50%25'],
      ['a Latin-1 character', 'café', 'vc:collection-slug:caf%C3%A9'],
    ])('percent-encodes %s', (_name, slug, key) => {
      expect(keysFor({ collectionSlug: slug })).toEqual(['vc:search', key]);
    });

    it('keeps visible ASCII values as they are', () => {
      expect(keysFor({ collectionSlug: 'shoes-2024_x.y~!' })).toEqual([
        'vc:search',
        'vc:collection-slug:shoes-2024_x.y~!',
      ]);
    });

    it('encodes ids and facet value ids too, so no value can add a key', () => {
      expect(
        keysFor({ collectionId: '1 vc:search', facetValueIds: ['2,3'], facetValueFilters: [] }),
      ).toEqual(['vc:search', 'vc:collection:1%20vc:search', 'vc:facet-value:2%2C3']);
    });

    it('produces only header-safe keys', () => {
      const keys = keysFor({ collectionSlug: '\u0000\r\n日本 ,ÿ\u{1F600}' });
      for (const key of keys) expect(key).toMatch(/^[\x21-\x7e]+$/);
      expect(keys.join(' ')).not.toMatch(/,/);
    });

    it(`caps the keys per response at ${MAX_TAG_KEYS}`, () => {
      const ids = Array.from({ length: 200 }, (_, i) => String(i));
      const keys = keysFor({ facetValueIds: ids });
      expect(keys).toHaveLength(MAX_TAG_KEYS);
      expect(keys[0]).toBe('vc:search');
    });
  });
});

describe('tagging helpers', () => {
  it('merges keys into an existing header without duplicates', () => {
    expect(mergeKeys('a b', ['b', 'c'])).toBe('a b c');
    expect(mergeKeys(undefined, ['x'])).toBe('x');
  });
  it('matches the shop path', () => {
    expect(isUnderPath('/shop-api?x=1', 'shop-api')).toBe(true);
    expect(isUnderPath('/admin-api', 'shop-api')).toBe(false);
    expect(isUnderPath('/shop-apix', 'shop-api')).toBe(false);
  });
});

import { gql } from 'graphql-tag';
import { describe, expect, it } from 'vitest';
import { dependencyKeys } from '../src/tagging/dependency-keys';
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

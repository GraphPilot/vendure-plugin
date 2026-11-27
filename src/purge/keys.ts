import type { ID } from '@vendure/core';

/** Surrogate key for one entity, e.g. `Product:id:5`. */
export function entityKey(type: string, field: string, value: ID): string {
  return `${type}:${field}:${value}`;
}

export type VcKeyKind =
  'search' | 'collection' | 'collection-slug' | 'facet-value' | 'graphpilot-verify';

/** Plugin-owned keys, always prefixed `vc:`. */
export function vcKey(kind: VcKeyKind, value?: ID): string {
  return value === undefined ? `vc:${kind}` : `vc:${kind}:${value}`;
}

/** Key for every cached object of a GraphQL type, e.g. `Product`. */
export function typeKey(type: string): string {
  return type;
}

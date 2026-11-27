import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import { CATALOG_TYPES } from './catalog-map';

/**
 * Fields of the order subtree that lead into catalog types, as `Type.field` coordinates for
 * `surrogate_key.ignored_fields`.
 *
 * Cart and checkout mutations return `Order`, and GraphPilot purges every entity key a mutation
 * response carries. Without these exclusions an anonymous `addItemToOrder` selecting
 * `lines { productVariant { id } }` would purge `ProductVariant:id:*` from the cache.
 *
 * Walks from `Order` through object and interface fields (through list and non-null wrappers, and
 * into every possible type of an interface or union) and collects each field whose named return
 * type is a catalog type. It does not descend into catalog types. Sorted, without duplicates.
 */
export function orderSubtreeIgnoredFields(schema: GraphQLSchema): string[] {
  const catalog = new Set(CATALOG_TYPES);
  const found = new Set<string>();
  const visited = new Set<string>();
  const queue: GraphQLNamedType[] = [];

  const enqueue = (type: GraphQLNamedType | null | undefined) => {
    if (!type || visited.has(type.name) || catalog.has(type.name)) return;
    visited.add(type.name);
    queue.push(type);
  };

  enqueue(schema.getType('Order'));
  while (queue.length > 0) {
    const type = queue.shift() as GraphQLNamedType;
    if (isUnionType(type)) {
      type.getTypes().forEach(enqueue);
      continue;
    }
    if (!isObjectType(type) && !isInterfaceType(type)) continue;
    if (isInterfaceType(type)) schema.getPossibleTypes(type).forEach(enqueue);
    for (const field of Object.values(type.getFields())) {
      const named = getNamedType(field.type);
      if (catalog.has(named.name)) {
        found.add(`${type.name}.${field.name}`);
      } else {
        enqueue(named);
      }
    }
  }

  return [...found].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

import {
  getNamedType,
  isInterfaceType,
  isLeafType,
  isObjectType,
  isUnionType,
  Kind,
  parse,
  print,
  printSchema,
  visit,
  type ArgumentNode,
  type ConstDirectiveNode,
  type DefinitionNode,
  type FieldDefinitionNode,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type InterfaceTypeDefinitionNode,
  type ObjectTypeDefinitionNode,
} from 'graphql';
import type { CacheOptions } from '../options';
import {
  CATALOG_ROOT_FIELDS,
  CATALOG_TYPES,
  PRICE_FIELDS,
  PRIVATE_ROOT_FIELDS,
  PRIVATE_TYPES,
  SURROGATE_KEYS,
  SURROGATE_KEY_IGNORED_FIELDS,
} from './catalog-map';
import { sortReport, type ExportReport, type UncachedReason } from './report';
import type { VendureFacts } from './vendure-facts';

/**
 * The directive definitions from the GraphPilot directive reference
 * (`reference/directives`). `maxAge` has no default, so an unannotated root or composite field
 * falls back to 0: not cached.
 */
const CACHE_CONTROL_DEFINITION = `directive @cacheControl(
  maxAge: Int
  scope: CacheControlScope
  inheritMaxAge: Boolean
  swr: Int
) on OBJECT | INTERFACE | UNION | FIELD_DEFINITION`;
const CACHE_CONTROL_SCOPE_DEFINITION = `enum CacheControlScope {
  PUBLIC
  PRIVATE
}`;
const SURROGATE_KEY_DEFINITION = `directive @surrogateKey(
  static: String
  of: String
  ignore: Boolean
) repeatable on SCALAR | OBJECT | FIELD_DEFINITION | INTERFACE | UNION | ENUM`;
/**
 * As introduced in graphpilot-proxy PR #847 (not yet in the public directive reference): on a
 * mutation field, `automatic: false` switches automatic invalidation off for that mutation. An
 * operation purges nothing automatically only if every selected mutation field carries it;
 * `Surrogate-Key` purges from the origin still apply. A runtime without it accepts the schema
 * but ignores the directive (unknown directives are ignored), so mutations purge as before.
 */
const INVALIDATE_DEFINITION = 'directive @invalidate(automatic: Boolean) on FIELD_DEFINITION';

interface Hint {
  maxAge?: number;
  swr?: number;
  inheritMaxAge?: boolean;
}

type FieldsType = GraphQLObjectType | GraphQLInterfaceType;

const UNCACHED: Hint = { maxAge: 0 };
const INHERIT: Hint = { inheritMaxAge: true };

/**
 * Annotates the Shop API schema with `@cacheControl` and `@surrogateKey` for GraphPilot.
 *
 * - Catalog types (see `catalog-map.ts`) and catalog root fields get the default `maxAge` and
 *   `swr`; scope is left out, which GraphPilot reads as `PUBLIC`.
 * - Fields of cached types that return a non-catalog composite type get `inheritMaxAge: true`
 *   (recursively), so `Product.translations` or `SearchResult.priceWithTax` do not drop a catalog
 *   query to the default of 0. Fields returning `Order`, `Customer` or `CurrentUser` (or a union
 *   or interface that may be one) are left at 0.
 * - Within cached types, custom fields, fields added by plugins and (under the price guard) price
 *   fields get an explicit `maxAge: 0`: GraphPilot takes the minimum over all selected fields, so
 *   selecting one leaves the response uncached. `cache.release` lifts that for a field.
 * - Every root query field outside the catalog map (core or added by a plugin) gets an explicit
 *   `maxAge: 0`, unless `cache.overrides` names it; otherwise a root field returning a catalog
 *   type would take that type's lifetime.
 * - Customer, order and session types and everything else not in the catalog map stay
 *   unannotated.
 *
 * `coreSchema` is the Shop API schema built from the same config without plugins and custom
 * fields; a field of a core type that is missing there was added by a plugin.
 *
 * Every core `Mutation` field gets `@invalidate(automatic: false)`, so cart and checkout
 * mutations, whose `Order` responses carry `ProductVariant`, `Product` and `Asset` keys, do not
 * purge the catalog. The plugin purges on Vendure events instead. Mutations added by plugins keep
 * automatic invalidation and are listed in `report.mutationsWithAutomaticInvalidation`.
 */
export function annotateSchema(
  schema: GraphQLSchema,
  cache: Required<CacheOptions>,
  vendureFacts: VendureFacts,
  coreSchema: GraphQLSchema,
): { sdl: string; report: ExportReport } {
  const catalog = new Set(CATALOG_TYPES);
  const privateTypes = new Set(PRIVATE_TYPES);
  const release = new Set(cache.release);
  const usedRelease = new Set<string>();
  const typeHints = new Map<string, Hint>();
  const fieldHints = new Map<string, Hint>();
  const uncached = new Map<string, UncachedReason>();
  const released: string[] = [];
  const warnings: string[] = [];
  const visited = new Set<string>();
  const cachedHint: Hint = { maxAge: cache.defaults.maxAge, swr: cache.defaults.swr };

  const customPricing = vendureFacts.customTaxZoneStrategy || vendureFacts.customPriceStrategy;
  const priceGuard = customPricing && !cache.allowCustomPricing;
  const priceFields = new Set(priceGuard ? PRICE_FIELDS : []);

  const isCoreType = (name: string) => coreSchema.getType(name) !== undefined;
  const isCoreField = (typeName: string, fieldName: string) => {
    const t = coreSchema.getType(typeName);
    return (isObjectType(t) || isInterfaceType(t)) && fieldName in t.getFields();
  };
  /**
   * A private type, a union or interface that may resolve to one, or a type with a field
   * returning one (a page such as `CustomerList`): no cached lifetime may reach it.
   */
  const leadsToPrivate = (named: GraphQLNamedType): boolean => {
    if (privateTypes.has(named.name)) return true;
    if (isUnionType(named)) return named.getTypes().some((t) => privateTypes.has(t.name));
    if (isInterfaceType(named)) {
      if (schema.getPossibleTypes(named).some((t) => privateTypes.has(t.name))) return true;
    }
    if (isObjectType(named) || isInterfaceType(named)) {
      return Object.values(named.getFields()).some((f) =>
        privateTypes.has(getNamedType(f.type).name),
      );
    }
    return false;
  };
  const markReleased = (coordinate: string) => {
    usedRelease.add(coordinate);
    released.push(coordinate);
  };

  /** Lets a cached parent's lifetime reach a non-catalog composite type and its fields. */
  const descend = (coordinate: string, named: GraphQLNamedType) => {
    if (isLeafType(named) || catalog.has(named.name) || leadsToPrivate(named)) return;
    fieldHints.set(coordinate, INHERIT);
    visitComposite(named);
  };

  const visitComposite = (named: GraphQLNamedType) => {
    if (visited.has(named.name)) return;
    visited.add(named.name);
    if (isUnionType(named)) {
      named.getTypes().forEach(visitComposite);
    } else if (isInterfaceType(named)) {
      processFields(named);
      schema.getPossibleTypes(named).forEach(visitComposite);
    } else if (isObjectType(named)) {
      processFields(named);
    }
  };

  const processCustomFields = (owner: string, container: GraphQLObjectType) => {
    visited.add(container.name);
    for (const field of Object.values(container.getFields())) {
      const coordinate = `${owner}.customFields.${field.name}`;
      const sdlCoordinate = `${container.name}.${field.name}`;
      if (release.has(coordinate)) {
        markReleased(coordinate);
        descend(sdlCoordinate, getNamedType(field.type));
      } else {
        fieldHints.set(sdlCoordinate, UNCACHED);
        uncached.set(coordinate, 'custom-field');
      }
    }
  };

  const processFields = (type: FieldsType) => {
    for (const field of Object.values(type.getFields())) {
      const coordinate = `${type.name}.${field.name}`;
      const named = getNamedType(field.type);
      if (priceFields.has(coordinate)) {
        fieldHints.set(coordinate, UNCACHED);
        uncached.set(coordinate, 'price-guard');
        continue;
      }
      if (field.name === 'customFields' && isObjectType(named) && !isCoreType(named.name)) {
        fieldHints.set(coordinate, INHERIT);
        processCustomFields(type.name, named);
        continue;
      }
      // Types missing from the core schema are reached only through a released custom or
      // plugin field; the release covers their fields.
      if (isCoreType(type.name) && !isCoreField(type.name, field.name)) {
        if (release.has(coordinate)) {
          markReleased(coordinate);
          descend(coordinate, named);
        } else {
          fieldHints.set(coordinate, UNCACHED);
          uncached.set(coordinate, 'plugin-field');
        }
        continue;
      }
      descend(coordinate, named);
    }
  };

  // Catalog types.
  for (const name of CATALOG_TYPES) {
    const type = schema.getType(name);
    if (!isObjectType(type)) {
      warnings.push(`Catalog type ${name} is not in the Shop API schema; nothing cached for it.`);
      continue;
    }
    typeHints.set(name, cachedHint);
    visitComposite(type);
  }

  // Root query fields.
  const query = schema.getQueryType();
  const catalogRoots = new Set(CATALOG_ROOT_FIELDS);
  const privateRoots = new Set(PRIVATE_ROOT_FIELDS);
  for (const name of CATALOG_ROOT_FIELDS) {
    if (!query?.getFields()[name]) {
      warnings.push(`Catalog root field Query.${name} is not in the Shop API schema.`);
    }
  }
  for (const field of Object.values(query?.getFields() ?? {})) {
    const coordinate = `Query.${field.name}`;
    const named = getNamedType(field.type);
    if (catalogRoots.has(field.name)) {
      fieldHints.set(coordinate, cachedHint);
      if (!isLeafType(named) && !catalog.has(named.name)) visitComposite(named);
      continue;
    }
    // Explicit 0, not left out: a field without a hint takes its return type's hint, so a root
    // field returning `Product` would otherwise be cached with Product's public lifetime.
    // `cache.overrides` below replaces it.
    fieldHints.set(coordinate, UNCACHED);
    if (!isCoreField('Query', field.name)) {
      uncached.set(coordinate, 'plugin-field');
      if (release.has(coordinate)) {
        usedRelease.add(coordinate);
        warnings.push(
          `${coordinate} is released, but a root field has no parent to inherit from; ` +
            `set cache.overrides['${coordinate}'] to cache it.`,
        );
      }
      continue;
    }
    if (privateRoots.has(field.name) || leadsToPrivate(named)) continue;
    uncached.set(coordinate, 'not-in-catalog-map');
  }

  // Overrides win over everything above.
  const overrideHints: Array<[Map<string, Hint>, string, Hint]> = [];
  for (const [coordinate, override] of Object.entries(cache.overrides)) {
    const target = resolveOverride(schema, coordinate);
    if (typeof target === 'string') {
      warnings.push(`cache.overrides['${coordinate}'] ignored: ${target}`);
      continue;
    }
    if (target.field === undefined) {
      overrideHints.push([
        typeHints,
        target.type,
        { maxAge: override.maxAge, swr: override.swr ?? cache.defaults.swr },
      ]);
      visitComposite(schema.getType(target.type) as GraphQLNamedType);
    } else {
      const hint: Hint = { maxAge: override.maxAge };
      if (override.swr !== undefined) hint.swr = override.swr;
      overrideHints.push([fieldHints, `${target.type}.${target.field.name}`, hint]);
      uncached.delete(coordinate);
      const named = getNamedType(target.field.type);
      if (!isLeafType(named) && !catalog.has(named.name) && !leadsToPrivate(named)) {
        visitComposite(named);
      }
    }
  }
  for (const [map, key, hint] of overrideHints) map.set(key, hint);

  for (const coordinate of release) {
    if (!usedRelease.has(coordinate)) {
      warnings.push(
        `cache.release entry '${coordinate}' matches no custom field or plugin field of a cached type.`,
      );
    }
  }
  warnings.push(...localizedReleaseWarnings(schema, release, usedRelease));

  // Mutations: automatic invalidation off for core mutations only.
  const invalidateOff = new Set<string>();
  const mutationsWithAutomaticInvalidation: string[] = [];
  const mutation = schema.getMutationType();
  for (const field of Object.values(mutation?.getFields() ?? {})) {
    const coordinate = `${mutation?.name}.${field.name}`;
    if (isCoreField(mutation?.name ?? 'Mutation', field.name)) {
      invalidateOff.add(coordinate);
    } else {
      mutationsWithAutomaticInvalidation.push(coordinate);
    }
  }

  if (priceGuard) {
    warnings.push(
      `Price fields (${PRICE_FIELDS.join(', ')}) are not cached: ${pricingReason(vendureFacts)}, ` +
        'so prices may differ per customer. Set cache.allowCustomPricing to true if they do not.',
    );
  } else if (customPricing) {
    warnings.push(
      `Price fields are cached although ${pricingReason(vendureFacts)}, because ` +
        'cache.allowCustomPricing is true.',
    );
  }

  const sdl = printAnnotated(schema, typeHints, fieldHints, invalidateOff, warnings);
  const report = sortReport({
    uncached: [...uncached].map(([coordinate, reason]) => ({ coordinate, reason })),
    released,
    mutationsWithAutomaticInvalidation,
    warnings,
  });
  return { sdl, report };
}

/**
 * A localized custom field appears twice in the Shop API: on the entity
 * (`Product.customFields.x`) and on its translation (`ProductTranslation.customFields.x`).
 * Releasing only one of them leaves the other uncached, which is rarely intended.
 */
function localizedReleaseWarnings(
  schema: GraphQLSchema,
  release: Set<string>,
  usedRelease: Set<string>,
): string[] {
  const warnings: string[] = [];
  for (const coordinate of release) {
    if (!usedRelease.has(coordinate)) continue;
    const match = /^(\w+)\.customFields\.(\w+)$/.exec(coordinate);
    if (!match) continue;
    const [, owner, name] = match;
    const counterpart = owner.endsWith('Translation')
      ? owner.slice(0, -'Translation'.length)
      : `${owner}Translation`;
    const other = `${counterpart}.customFields.${name}`;
    if (release.has(other)) continue;
    const type = schema.getType(counterpart);
    if (!isObjectType(type)) continue;
    const container = type.getFields().customFields;
    const named = container && getNamedType(container.type);
    if (isObjectType(named) && named.getFields()[name]) {
      warnings.push(
        `cache.release lists '${coordinate}' but not '${other}', the same localized custom ` +
          'field on the other type; that one stays uncached.',
      );
    }
  }
  return warnings;
}

function pricingReason(facts: VendureFacts): string {
  const reasons: string[] = [];
  if (facts.customTaxZoneStrategy) reasons.push('taxOptions.taxZoneStrategy is custom');
  if (facts.customPriceStrategy) {
    reasons.push('catalogOptions.productVariantPriceCalculationStrategy is custom');
  }
  return reasons.join(' and ');
}

/** Resolves `Type`, `Type.field` or `Type.customFields.name` to what the SDL annotates. */
function resolveOverride(
  schema: GraphQLSchema,
  coordinate: string,
): { type: string; field?: GraphQLField<unknown, unknown> } | string {
  const parts = coordinate.split('.');
  const type = schema.getType(parts[0]);
  if (!isObjectType(type) && !isInterfaceType(type)) {
    return `${parts[0]} is not an object or interface type of the Shop API.`;
  }
  if (parts.length === 1) return { type: type.name };
  if (type === schema.getMutationType() || type === schema.getSubscriptionType()) {
    return 'mutations and subscriptions are never cached.';
  }
  const field = type.getFields()[parts[1]];
  if (!field) return `${type.name} has no field ${parts[1]}.`;
  if (parts.length === 2) return { type: type.name, field };
  const container = getNamedType(field.type);
  if (parts.length === 3 && parts[1] === 'customFields' && isObjectType(container)) {
    const custom = container.getFields()[parts[2]];
    if (custom) return { type: container.name, field: custom };
  }
  return `${coordinate} is not a field of the Shop API.`;
}

function printAnnotated(
  schema: GraphQLSchema,
  typeHints: Map<string, Hint>,
  fieldHints: Map<string, Hint>,
  invalidateOff: Set<string>,
  warnings: string[],
): string {
  const doc = parse(printSchema(schema));

  const annotateFields = (
    typeName: string,
    fields: readonly FieldDefinitionNode[] | undefined,
  ): FieldDefinitionNode[] | undefined =>
    fields?.map((f) => {
      const coordinate = `${typeName}.${f.name.value}`;
      const added: ConstDirectiveNode[] = [];
      const hint = fieldHints.get(coordinate);
      if (hint) added.push(cacheControl(hint));
      if (invalidateOff.has(coordinate)) added.push(invalidateAutomaticOff());
      if (SURROGATE_KEY_IGNORED_FIELDS.includes(coordinate)) added.push(surrogateKeyIgnore());
      return added.length > 0 ? { ...f, directives: [...(f.directives ?? []), ...added] } : f;
    });

  const annotateType = <T extends ObjectTypeDefinitionNode | InterfaceTypeDefinitionNode>(
    node: T,
  ): T => {
    const name = node.name.value;
    const added: ConstDirectiveNode[] = [];
    const hint = typeHints.get(name);
    if (hint) added.push(cacheControl(hint));
    for (const of of SURROGATE_KEYS[name] ?? []) added.push(surrogateKey(of));
    return {
      ...node,
      directives: [...(node.directives ?? []), ...added],
      fields: annotateFields(name, node.fields),
    };
  };

  const annotated = visit(doc, {
    ObjectTypeDefinition: annotateType,
    InterfaceTypeDefinition: annotateType,
  });

  const prepend: DefinitionNode[] = [];
  const add = (exists: boolean, name: string, sdl: string) => {
    if (exists) {
      warnings.push(`The Shop API schema already defines ${name}; its definition is kept as is.`);
    } else {
      prepend.push(...parse(sdl).definitions);
    }
  };
  add(!!schema.getDirective('cacheControl'), '@cacheControl', CACHE_CONTROL_DEFINITION);
  add(!!schema.getType('CacheControlScope'), 'CacheControlScope', CACHE_CONTROL_SCOPE_DEFINITION);
  add(!!schema.getDirective('surrogateKey'), '@surrogateKey', SURROGATE_KEY_DEFINITION);
  add(!!schema.getDirective('invalidate'), '@invalidate', INVALIDATE_DEFINITION);

  return print({ ...annotated, definitions: [...prepend, ...annotated.definitions] }) + '\n';
}

function cacheControl(hint: Hint): ConstDirectiveNode {
  const args: ArgumentNode[] = [];
  if (hint.maxAge !== undefined) args.push(intArg('maxAge', hint.maxAge));
  if (hint.swr !== undefined) args.push(intArg('swr', hint.swr));
  if (hint.inheritMaxAge) {
    args.push({
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: 'inheritMaxAge' },
      value: { kind: Kind.BOOLEAN, value: true },
    });
  }
  return directive('cacheControl', args);
}

function invalidateAutomaticOff(): ConstDirectiveNode {
  return directive('invalidate', [
    {
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: 'automatic' },
      value: { kind: Kind.BOOLEAN, value: false },
    },
  ]);
}

function surrogateKeyIgnore(): ConstDirectiveNode {
  return directive('surrogateKey', [
    {
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: 'ignore' },
      value: { kind: Kind.BOOLEAN, value: true },
    },
  ]);
}

function surrogateKey(of: string): ConstDirectiveNode {
  return directive('surrogateKey', [
    {
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: 'of' },
      value: { kind: Kind.STRING, value: of },
    },
  ]);
}

function intArg(name: string, value: number): ArgumentNode {
  return {
    kind: Kind.ARGUMENT,
    name: { kind: Kind.NAME, value: name },
    value: { kind: Kind.INT, value: String(value) },
  };
}

function directive(name: string, args: ArgumentNode[]): ConstDirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: name },
    arguments: args as ConstDirectiveNode['arguments'],
  };
}

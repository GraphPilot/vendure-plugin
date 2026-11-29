import { Kind, valueFromASTUntyped } from 'graphql';
import type {
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  OperationDefinitionNode,
  SelectionSetNode,
} from 'graphql';
import { Logger } from '@vendure/core';
import { LOGGER_CTX } from '../constants';
import { vcKey } from '../purge/keys';

type Vars = Record<string, unknown>;

/** Most dependency keys one response is tagged with; a query naming more drops the rest. */
export const MAX_TAG_KEYS = 64;

function isId(value: unknown): value is string | number {
  return (typeof value === 'string' && value !== '') || typeof value === 'number';
}

function asList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function argsOf(field: FieldNode, variables: Vars): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const arg of field.arguments ?? []) {
    out[arg.name.value] = valueFromASTUntyped(arg.value, variables);
  }
  return out;
}

function searchKeys(field: FieldNode, variables: Vars): string[] {
  const keys = [vcKey('search')];
  const input = argsOf(field, variables).input;
  if (typeof input !== 'object' || input === null) return keys;
  const i = input as Record<string, unknown>;
  if (isId(i.collectionId)) keys.push(vcKey('collection', i.collectionId));
  if (isId(i.collectionSlug)) keys.push(vcKey('collection-slug', i.collectionSlug));
  for (const filter of asList(i.facetValueFilters)) {
    if (typeof filter !== 'object' || filter === null) continue;
    const f = filter as Record<string, unknown>;
    for (const id of [...asList(f.and), ...asList(f.or)]) {
      if (isId(id)) keys.push(vcKey('facet-value', id));
    }
  }
  for (const id of asList(i.facetValueIds)) {
    if (isId(id)) keys.push(vcKey('facet-value', id));
  }
  return keys;
}

function collectionKeys(field: FieldNode, variables: Vars): string[] {
  const args = argsOf(field, variables);
  const keys: string[] = [];
  if (isId(args.id)) keys.push(vcKey('collection', args.id));
  if (isId(args.slug)) keys.push(vcKey('collection-slug', args.slug));
  return keys;
}

function rootFields(
  selectionSet: SelectionSetNode,
  fragments: Map<string, FragmentDefinitionNode>,
  seen = new Set<string>(),
): FieldNode[] {
  const fields: FieldNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      fields.push(sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fields.push(...rootFields(sel.selectionSet, fragments, seen));
    } else {
      const name = sel.name.value;
      const fragment = fragments.get(name);
      if (fragment && !seen.has(name)) {
        fields.push(...rootFields(fragment.selectionSet, fragments, new Set(seen).add(name)));
      }
    }
  }
  return fields;
}

function pickOperation(
  document: DocumentNode,
  operationName?: string,
): OperationDefinitionNode | undefined {
  const operations = document.definitions.filter(
    (d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION,
  );
  if (operationName) return operations.find((o) => o.name?.value === operationName);
  return operations.length === 1 ? operations[0] : undefined;
}

/**
 * The supplied variables plus the operation's default value for every variable that was not
 * supplied, as GraphQL execution sees them. A supplied `null` stays `null`.
 */
function withDefaults(op: OperationDefinitionNode, variables: Vars): Vars {
  const out: Vars = { ...variables };
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    if (def.defaultValue && !Object.prototype.hasOwnProperty.call(variables, name)) {
      out[name] = valueFromASTUntyped(def.defaultValue);
    }
  }
  return out;
}

/**
 * Runtime dependency keys of a Shop API query: the `vc:` keys the purge rules
 * emit when something that could change the result is edited. Mutations,
 * subscriptions, introspection and unrelated fields give no keys.
 */
export function dependencyKeys(
  operation: DocumentNode,
  variables: Vars = {},
  operationName?: string,
): string[] {
  const op = pickOperation(operation, operationName);
  if (!op || op.operation !== 'query') return [];
  variables = withDefaults(op, variables);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of operation.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
  }
  const keys = new Set<string>();
  for (const field of rootFields(op.selectionSet, fragments)) {
    const name = field.name.value;
    const found =
      name === 'search'
        ? searchKeys(field, variables)
        : name === 'collection'
          ? collectionKeys(field, variables)
          : [];
    for (const key of found) keys.add(key);
  }
  const all = [...keys];
  if (all.length > MAX_TAG_KEYS) {
    Logger.debug(
      `GraphPilot tagged a Shop API response with the first ${MAX_TAG_KEYS} of ${all.length} dependency keys; the rest were dropped.`,
      LOGGER_CTX,
    );
    return all.slice(0, MAX_TAG_KEYS);
  }
  return all;
}

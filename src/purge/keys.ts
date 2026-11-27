import type { ID } from '@vendure/core';

/** Surrogate key for one entity, e.g. `Product:id:5`. */
export function entityKey(type: string, field: string, value: ID): string {
  return `${type}:${field}:${value}`;
}

export type VcKeyKind =
  'search' | 'collection' | 'collection-slug' | 'facet-value' | 'graphpilot-verify';

/**
 * Makes a key value safe for a `Surrogate-Key` header and the purge API: visible ASCII
 * (0x21 to 0x7E) except the comma stays as it is, everything else (and `%` itself, so the
 * encoding stays unambiguous) is percent-encoded as UTF-8. A space or comma would otherwise
 * split the value into extra keys, and a control or non-Latin character makes Node refuse the
 * header.
 */
export function encodeKeyValue(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code >= 0x21 && code <= 0x7e && char !== ',' && char !== '%') {
      out += char;
    } else {
      for (const byte of Buffer.from(char, 'utf8')) {
        out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
      }
    }
  }
  return out;
}

/**
 * Plugin-owned keys, always prefixed `vc:`. The value is encoded with `encodeKeyValue`, so the
 * runtime tags (built from client input) and the purge rules produce the same key.
 */
export function vcKey(kind: VcKeyKind, value?: ID): string {
  return value === undefined ? `vc:${kind}` : `vc:${kind}:${encodeKeyValue(String(value))}`;
}

/** Key for every cached object of a GraphQL type, e.g. `Product`. */
export function typeKey(type: string): string {
  return type;
}

import { types } from 'node:util';
import { parseDocument, visit } from 'yaml';
import { TimonelError } from '../contracts/diagnostics.js';
import type { SchemaData } from './schema-model.js';

export const MAX_SCHEMA_BYTES = 1024 * 1024;
export const MAX_SCHEMA_NODES = 20_000;
export const MAX_SCHEMA_DEPTH = 64;

export function invalidSchema(): never {
  throw new TimonelError('VALUE_SCHEMA_INVALID');
}

export function schemaRecord(value: unknown): value is { readonly [key: string]: SchemaData } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse only JSON; the YAML AST is used solely to detect duplicate JSON keys. */
export function readSchemaDocument(bytes: Uint8Array): { text: string; data: SchemaData } {
  if (types.isProxy(bytes) || !types.isUint8Array(bytes)) invalidSchema();
  if (bytes.byteLength > MAX_SCHEMA_BYTES) throw new TimonelError('VALUE_SCHEMA_LIMIT');
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const raw: unknown = JSON.parse(text);
    // Bound the JSON tree before invoking the duplicate-key checker.
    let count = 0;
    function snapshot(value: unknown, depth: number): SchemaData {
      if (++count > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH)
        throw new TimonelError('VALUE_SCHEMA_LIMIT');
      if (value === null || typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        if (Buffer.from(value, 'utf8').toString('utf8') !== value) invalidSchema();
        return value;
      }
      if (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value))
      )
        return value;
      if (Array.isArray(value))
        return Object.freeze(value.map((item) => snapshot(item, depth + 1)));
      if (!schemaRecord(value)) invalidSchema();
      const entries: [string, SchemaData][] = [];
      for (const [key, item] of Object.entries(value)) {
        if (Buffer.from(key, 'utf8').toString('utf8') !== key) invalidSchema();
        entries.push([key, snapshot(item, depth + 1)]);
      }
      const result: { [key: string]: SchemaData } = Object.fromEntries(entries);
      Object.setPrototypeOf(result, null);
      return Object.freeze(result);
    }
    const data = snapshot(raw, 0);
    const doc = parseDocument(text, { schema: 'json', strict: true, uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length) invalidSchema();
    visit(doc, { Alias: () => invalidSchema() });
    return { text, data };
  } catch (error) {
    if (error instanceof TimonelError) throw error;
    return invalidSchema();
  }
}

/** Escape one RFC 6901 pointer token. */
export function pointerToken(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Resolve only recognized schema positions in a same-document JSON Pointer.
 * Do not interpret data inside annotations as schemas or cross URI scopes.
 */
export function localPointer(
  root: SchemaData,
  reference: string,
): { pointer: string; value: SchemaData } | undefined {
  if (!reference.startsWith('#')) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(1));
  } catch {
    return undefined;
  }
  if (pointer === '') return { pointer, value: root };
  if (!pointer.startsWith('/')) return undefined;
  const tokens: string[] = [];
  for (const encoded of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(encoded)) return undefined;
    tokens.push(encoded.replaceAll('~1', '/').replaceAll('~0', '~'));
  }
  let value = root;
  for (let index = 0; index < tokens.length;) {
    if (
      !schemaRecord(value) ||
      Object.hasOwn(value, '$id') ||
      Object.hasOwn(value, 'id') ||
      (index !== 0 && Object.hasOwn(value, '$schema'))
    )
      return undefined;
    const key = tokens[index++];
    if (key === undefined || !Object.hasOwn(value, key)) return undefined;
    const child: SchemaData | undefined = value[key];
    if (child === undefined) return undefined;
    if (key === 'properties' || key === 'definitions' || key === '$defs') {
      const name = tokens[index++];
      if (name === undefined || !schemaRecord(child) || !Object.hasOwn(child, name))
        return undefined;
      const schema = child[name];
      if (schema === undefined) return undefined;
      value = schema;
    } else if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      const position = tokens[index++];
      if (
        position === undefined ||
        !Array.isArray(child) ||
        !/^(0|[1-9][0-9]*)$/.test(position) ||
        !Object.hasOwn(child, position)
      )
        return undefined;
      const schema: SchemaData | undefined = child[Number(position)];
      if (schema === undefined) return undefined;
      value = schema;
    } else if (key === 'additionalProperties' || key === 'items') {
      if (Array.isArray(child)) return undefined;
      value = child;
    } else return undefined;
  }
  if (typeof value !== 'boolean' && !schemaRecord(value)) return undefined;
  return { pointer: '/' + tokens.map(pointerToken).join('/'), value };
}

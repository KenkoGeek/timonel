import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import type { SchemaData } from './schema-model.js';

const MAX_BYTES = 1024 * 1024;
const MAX_NODES = 20_000;
const MAX_DEPTH = 64;

function invalid(): never {
  throw new TimonelError('VALUE_VALIDATION_INPUT');
}
function limit(): never {
  throw new TimonelError('VALUE_VALIDATION_LIMIT');
}

/** Admit bounded JSON data without evaluating user-defined getters or serializers. */
export function snapshotValidationInput(input: unknown): SchemaData {
  const ancestors = new Set<object>();
  let nodes = 0;
  let bytes = 0;
  function charge(text: string) {
    if (text.length > MAX_BYTES || Buffer.from(text, 'utf8').toString('utf8') !== text) {
      if (text.length > MAX_BYTES) limit();
      invalid();
    }
    bytes += Buffer.byteLength(JSON.stringify(text)) + 2;
    if (bytes > MAX_BYTES) limit();
  }
  function property(object: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    return descriptor.value;
  }
  function visit(value: unknown, depth: number): SchemaData {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) limit();
    bytes += 8;
    if (bytes > MAX_BYTES) limit();
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      charge(value);
      return value;
    }
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    ) {
      charge(String(value));
      return value;
    }
    if (typeof value !== 'object' || value === null || types.isProxy(value) || ancestors.has(value))
      invalid();
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > MAX_NODES) limit();
        if (
          Object.getPrototypeOf(value) !== Array.prototype ||
          Reflect.ownKeys(value).length !== value.length + 1
        )
          invalid();
        const result: SchemaData[] = [];
        for (let i = 0; i < value.length; i++)
          result.push(visit(property(value, String(i)), depth + 1));
        return Object.freeze(result);
      }
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) invalid();
      const keys = Reflect.ownKeys(value);
      if (keys.length > MAX_NODES) limit();
      const entries: [string, SchemaData][] = [];
      for (const key of keys) {
        if (typeof key !== 'string' || key.includes('\0')) invalid();
        charge(key);
        entries.push([key, visit(property(value, key), depth + 1)]);
      }
      const result: Record<string, SchemaData> = Object.fromEntries(entries);
      Object.setPrototypeOf(result, null);
      return Object.freeze(result);
    } finally {
      ancestors.delete(value);
    }
  }
  return visit(input, 0);
}

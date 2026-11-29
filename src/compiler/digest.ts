import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';

/** JSON data accepted by the canonical artifact serializer. */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

/** A SHA-256 digest encoded as a lowercase hexadecimal string with an algorithm prefix. */
export type ContentDigest = `sha256:${string}`;

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function validText(value: string): string {
  if (Buffer.from(value, 'utf8').toString('utf8') !== value) return invalid();
  return value;
}

function dataProperty(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return invalid();
  return descriptor.value;
}

function serialize(value: unknown, ancestors: Set<object>, depth: number): string {
  if (depth > 128) return invalid();
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(validText(value));
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      return invalid();
    return JSON.stringify(value);
  }
  if (typeof value !== 'object' || types.isProxy(value) || ancestors.has(value)) return invalid();
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        Reflect.ownKeys(value).length !== value.length + 1
      )
        return invalid();
      const items: string[] = [];
      for (let index = 0; index < value.length; index++) {
        items.push(serialize(dataProperty(value, String(index)), ancestors, depth + 1));
      }
      return '[' + items.join(',') + ']';
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return invalid();
    const keys: string[] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return invalid();
      keys.push(validText(key));
    }
    // RFC 8785 orders raw property names by UTF-16 code units, not locale.
    // Emit directly: rebuilding an object would reorder integer-like keys.
    return (
      '{' +
      keys
        .sort()
        .map(
          (key) =>
            JSON.stringify(key) + ':' + serialize(dataProperty(value, key), ancestors, depth + 1),
        )
        .join(',') +
      '}'
    );
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Serialize a strict JSON data tree using RFC 8785 ordering and ECMAScript
 * primitive encodings. No getters, serializers or proxies are executed.
 * @param value - Plain JSON-compatible data; no implicit conversions.
 * @returns Canonical JSON without whitespace or a trailing newline.
 * @throws TimonelError for invalid Unicode, unsupported data, cycles, unsafe
 * integers or nesting deeper than 128. This is a restricted JCS profile:
 * integers outside the safe integer range are intentionally rejected.
 */
export function canonicalJson(value: CanonicalValue): string {
  return serialize(value, new Set(), 0);
}

/**
 * Hash exact artifact bytes using the native SHA-256 implementation.
 * @param content - UTF-8 text or bytes, without newline or Unicode normalization.
 * @returns Algorithm-prefixed lowercase hexadecimal digest.
 * @throws TimonelError for malformed Unicode or unsupported input.
 */
export function sha256(content: string | Uint8Array): ContentDigest {
  const hash = createHash('sha256');
  if (typeof content === 'string') hash.update(validText(content), 'utf8');
  else if (!types.isProxy(content) && types.isUint8Array(content)) hash.update(content);
  else return invalid();
  return `sha256:${hash.digest('hex')}`;
}

/**
 * Hash canonical JSON bytes for a structured artifact contract.
 * @param value - Validated JSON-compatible data.
 * @returns SHA-256 digest of the canonical serialization.
 */
export function digestCanonical(value: CanonicalValue): ContentDigest {
  return sha256(canonicalJson(value));
}

/**
 * Validate the exact digest representation without coercing input.
 * @param value - Candidate digest from an external artifact or lock.
 * @returns True only for an algorithm-prefixed, 64-digit lowercase hex digest.
 */
export function isContentDigest(value: unknown): value is ContentDigest {
  return typeof value === 'string' && value.length === 71 && /^sha256:[0-9a-f]{64}$/.test(value);
}

/**
 * Verify the exact bytes of an artifact against a validated digest.
 * @param content - Artifact bytes or UTF-8 text.
 * @param expected - Expected content digest.
 * @returns Whether the bytes match the expected digest.
 * @throws TimonelError if the expected digest or content is malformed.
 */
export function verifyDigest(content: string | Uint8Array, expected: ContentDigest): boolean {
  if (!isContentDigest(expected)) return invalid();
  return sha256(content) === expected;
}

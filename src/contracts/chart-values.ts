import { types } from 'node:util';
import { TimonelError } from './diagnostics.js';

/** Data values supported by a native Helm values document, not executable templates. */
export type ChartValue = string | number | boolean | null | ChartValues | readonly ChartValue[];

/** Helm values mapping; use the global key for values shared with subcharts. */
export interface ChartValues {
  readonly [key: string]: ChartValue;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function snapshot(value: unknown, ancestors: Set<object>, depth: number): ChartValue {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (Buffer.from(value, 'utf8').toString('utf8') !== value) return invalid();
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) return invalid();
    return value;
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    depth > 128 ||
    types.isProxy(value) ||
    ancestors.has(value)
  ) {
    return invalid();
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return invalid();
      const result: ChartValue[] = [];
      if (Reflect.ownKeys(value).length !== value.length + 1) return invalid();
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return invalid();
        result.push(snapshot(descriptor.value, ancestors, depth + 1));
      }
      return Object.freeze(result);
    }

    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return invalid();
    const entries: [string, ChartValue][] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (
        typeof key !== 'string' ||
        key.includes('\0') ||
        Buffer.from(key, 'utf8').toString('utf8') !== key
      )
        return invalid();
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        return invalid();
      }
      entries.push([key, snapshot(descriptor.value, ancestors, depth + 1)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } finally {
    ancestors.delete(value);
  }
}

function isMapping(value: ChartValue): value is ChartValues {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @internal Validate a general JSON-compatible mapping at a data boundary. */
export function snapshotMapping(value: unknown): ChartValues {
  const result = snapshot(value, new Set(), 0);
  if (!isMapping(result)) return invalid();
  return result;
}

/**
 * Validate and snapshot a values mapping without invoking getters or serializers.
 *
 * @param values - Plain, finite, acyclic data mapping.
 * @returns Deeply frozen data with no reference to the original mutable objects.
 * @throws TimonelError for unsupported values, accessors or cycles.
 */
export function snapshotValues(values: unknown): ChartValues {
  const result = snapshotMapping(values);
  if (Object.hasOwn(result, 'global')) {
    const global = result.global;
    if (global === undefined || !isMapping(global)) return invalid();
  }
  if (Object.hasOwn(result, 'tags')) {
    const tags = result.tags;
    if (
      tags === undefined ||
      !isMapping(tags) ||
      Object.values(tags).some((tag) => typeof tag !== 'boolean')
    ) {
      return invalid();
    }
  }
  return result;
}

import { types } from 'node:util';
import { TimonelError } from './diagnostics.js';
import { collectionExpression, type Expression } from './expressions.js';
import type { ChartValue } from './chart-values.js';

/** Map result with no unsupported assertion about the keys or merged nested types. */
export type HelmMap = Readonly<Record<string, unknown>>;
type Fields = Readonly<Record<string, Expression<ChartValue>>>;
type FieldValues<T extends Fields> = {
  readonly [K in keyof T]: T[K] extends Expression<infer V> ? V : never;
};

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/** Pure authoring facade over Sprig collections.
 * Deep merge follows upstream Sprig/Mergo precedence, not JS object spread.
 * Results of arbitrary merges have unknown members until checked/refined.
 */
export const HelmMaps = Object.freeze({
  /** Build a statically keyed dictionary from deferred expressions. */
  dict<T extends Fields>(fields: T): Expression<FieldValues<T>> {
    if (
      typeof fields !== 'object' ||
      fields === null ||
      types.isProxy(fields) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(fields))
    )
      invalid();
    const keys = Reflect.ownKeys(fields);
    if (keys.length > 256) invalid();
    const names: string[] = [];
    const args: Expression<unknown>[] = [];
    for (const key of keys) {
      if (typeof key !== 'string') invalid();
      const slot = Object.getOwnPropertyDescriptor(fields, key);
      if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
      names.push(key);
      args.push(slot.value as Expression<unknown>);
    }
    return collectionExpression<FieldValues<T>>('dict', args, names);
  },
  /** Destination precedence, with Sprig's empty-value behavior. All operands copied. */
  merge: (
    destination: Expression<HelmMap>,
    source: Expression<HelmMap>,
    ...sources: Expression<HelmMap>[]
  ): Expression<HelmMap> => collectionExpression('merge', [destination, source, ...sources]),
  /** Rightmost precedence, with Sprig's overwrite behavior. All operands copied. */
  mergeOverwrite: (
    destination: Expression<HelmMap>,
    source: Expression<HelmMap>,
    ...sources: Expression<HelmMap>[]
  ): Expression<HelmMap> =>
    collectionExpression('mergeOverwrite', [destination, source, ...sources]),
  /** Set a key on a deep copy, not on the original destination. */
  set: (
    map: Expression<HelmMap>,
    key: string,
    value: Expression<ChartValue>,
  ): Expression<HelmMap> => collectionExpression('set', [map, value], [key]),
  /** Remove a key on a deep copy. */
  unset: (map: Expression<HelmMap>, key: string): Expression<HelmMap> =>
    collectionExpression('unset', [map], [key]),
  /** Sorted unique keys across one or more maps (not upstream unordered keys). */
  keys: (map: Expression<HelmMap>, ...maps: Expression<HelmMap>[]): Expression<readonly string[]> =>
    collectionExpression('keys', [map, ...maps]),
  pick: (map: Expression<HelmMap>, key: string, ...keys: string[]): Expression<HelmMap> =>
    collectionExpression('pick', [map], [key, ...keys]),
  omit: (map: Expression<HelmMap>, key: string, ...keys: string[]): Expression<HelmMap> =>
    collectionExpression('omit', [map], [key, ...keys]),
  pluck: (
    key: string,
    map: Expression<HelmMap>,
    ...maps: Expression<HelmMap>[]
  ): Expression<readonly unknown[]> => collectionExpression('pluck', [map, ...maps], [key]),
  /** Upstream dig semantics: a missing key uses fallback; a non-map intermediate fails. */
  dig: (
    map: Expression<HelmMap>,
    fallback: Expression<ChartValue>,
    key: string,
    ...keys: string[]
  ): Expression<unknown> => collectionExpression('dig', [map, fallback], [key, ...keys]),
});

/** Create a typed immutable list; heterogeneous element types are preserved as a union. */
export function helmList<T extends readonly Expression<ChartValue>[]>(
  ...items: T
): Expression<{
  readonly [K in keyof T]: T[K] extends Expression<infer V> ? V : never;
}> {
  return collectionExpression('list', items);
}

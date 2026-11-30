import { TimonelError } from './diagnostics.js';

/** Scalar data representable as a Go template literal. */
export type ExpressionScalar = string | number | boolean | null;

/** Internal immutable syntax tree; nodes are constructed by the typed API. */
export type ExpressionNode =
  | Readonly<{ kind: 'literal'; value: ExpressionScalar }>
  | Readonly<{ kind: 'values' }>
  | Readonly<{ kind: 'binding'; id: symbol }>
  | Readonly<{ kind: 'field'; object: ExpressionNode; key: string }>
  | Readonly<{ kind: 'index'; collection: ExpressionNode; index: ExpressionNode }>
  | Readonly<{ kind: 'call'; name: FunctionName; args: readonly ExpressionNode[] }>;

type FunctionName = 'eq' | 'not' | 'and' | 'or' | 'upper' | 'lower' | 'empty';

const CONSTRUCT = Symbol('expression-construction');
let readOwnedExpression: (value: Expression<unknown>) => ExpressionNode;
let createBinding: <V>(id: symbol) => Expression<V>;
type FieldKey<T> = T extends readonly unknown[]
  ? never
  : T extends object
    ? Extract<keyof T, string>
    : never;

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function validText(value: string): boolean {
  return typeof value === 'string' && Buffer.from(value, 'utf8').toString('utf8') === value;
}

/**
 * A deferred Helm expression carrying its expected result type, not its value.
 *
 * @remarks
 * Type parameters describe the declared values contract. They do not evaluate
 * Helm, validate external overrides or stand in for a JavaScript primitive.
 * Field selection uses real keyof checking, with no proxy or primitive cast.
 */
export class Expression<T> {
  // Protected retains the generic type in emitted declarations; private
  // declarations erase it, making unrelated Expression<T> types assignable.
  declare protected readonly resultType: T;
  readonly #node: ExpressionNode;

  private constructor(token: typeof CONSTRUCT, node: ExpressionNode) {
    if (token !== CONSTRUCT) invalid();
    this.#node = Object.freeze(node);
    Object.freeze(this);
  }

  /** Read a validated expression tree for compiler lowering. */
  get ast(): ExpressionNode {
    return this.#node;
  }

  /**
   * Create a reference to the chart's root values context.
   * @typeParam V - Declared shape of the chart values.
   */
  static values<V extends object>(): Expression<V> {
    return new Expression<V>(CONSTRUCT, { kind: 'values' });
  }

  /**
   * Construct an immutable scalar literal, including false, zero and null.
   * @param value - Data, never template source.
   */
  static literal<V extends ExpressionScalar>(value: V): Expression<V> {
    if (
      value !== null &&
      typeof value !== 'boolean' &&
      !(typeof value === 'string' && validText(value)) &&
      !(
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value))
      )
    )
      invalid();
    return new Expression<V>(CONSTRUCT, { kind: 'literal', value });
  }

  static {
    readOwnedExpression = (value) => {
      if (typeof value !== 'object' || value === null || !(#node in value)) return invalid();
      return value.#node;
    };
    createBinding = <V>(id: symbol): Expression<V> => {
      if (typeof id !== 'symbol') invalid();
      return new Expression<V>(CONSTRUCT, { kind: 'binding', id });
    };
  }

  /**
   * Check whether a runtime value is an authentic expression instance.
   * @param value - Candidate supplied at a compiler boundary.
   */
  static is(value: unknown): value is Expression<unknown> {
    return (
      typeof value === 'object' && value !== null && #node in value && value.#node !== undefined
    );
  }

  /**
   * Select a declared object property, including keys containing dots or hyphens.
   * @param key - A key present in the object's declared type.
   */
  field<K extends FieldKey<NonNullable<T>> & keyof NonNullable<T>>(
    key: K,
  ): Expression<NonNullable<T>[K]> {
    if (typeof key !== 'string' || !validText(key)) invalid();
    return new Expression<NonNullable<T>[K]>(CONSTRUCT, { kind: 'field', object: this.#node, key });
  }

  /**
   * Read an array element by a deferred numeric index.
   * @param index - Helm-time integer index; bounds are checked by Helm.
   */
  at<E>(this: Expression<readonly E[]>, index: Expression<number>): Expression<E> {
    return new Expression<E>(CONSTRUCT, {
      kind: 'index',
      collection: this.#node,
      index: readExpression(index),
    });
  }

  static #call<V>(name: FunctionName, args: readonly Expression<unknown>[]): Expression<V> {
    return new Expression<V>(CONSTRUCT, {
      kind: 'call',
      name,
      args: Object.freeze(args.map(readExpression)),
    });
  }

  /** Compare two scalar expressions of a compatible type using Go's eq. */
  static equal<V extends ExpressionScalar>(
    left: Expression<V>,
    right: Expression<NoInfer<V>>,
  ): Expression<boolean> {
    return Expression.#call('eq', [left, right]);
  }

  /** Negate a boolean expression. */
  static not(value: Expression<boolean>): Expression<boolean> {
    return Expression.#call('not', [value]);
  }

  /** Evaluate two boolean expressions with Helm's short-circuit and. */
  static and(left: Expression<boolean>, right: Expression<boolean>): Expression<boolean> {
    return Expression.#call('and', [left, right]);
  }

  /** Evaluate two boolean expressions with Helm's short-circuit or. */
  static or(left: Expression<boolean>, right: Expression<boolean>): Expression<boolean> {
    return Expression.#call('or', [left, right]);
  }

  /** Convert a deferred string to uppercase using Sprig. */
  static upper(value: Expression<string>): Expression<string> {
    return Expression.#call('upper', [value]);
  }

  /** Convert a deferred string to lowercase using Sprig. */
  static lower(value: Expression<string>): Expression<string> {
    return Expression.#call('lower', [value]);
  }

  /** Check whether Helm considers a deferred value empty. */
  static empty(value: Expression<unknown>): Expression<boolean> {
    return Expression.#call('empty', [value]);
  }
}

/** @internal Construct an isolated compiler-owned lexical reference. */
export function lexicalBinding<V>(id: symbol): Expression<V> {
  return createBinding<V>(id);
}

/** @internal Validate expression ownership at a lowering boundary. */
export function readExpression(value: Expression<unknown>): ExpressionNode {
  return readOwnedExpression(value);
}

/**
 * Build a typed reference to the chart's Helm-time values.
 * @typeParam T - Declared values shape; external overrides require schema validation.
 */
export function valuesRef<T extends object>(): Expression<T> {
  return Expression.values<T>();
}

/**
 * Build a scalar data expression without allowing source-code injection.
 * @param value - Literal data to encode using Go template syntax.
 */
export function literal<T extends ExpressionScalar>(value: T): Expression<T> {
  return Expression.literal(value);
}

import { TimonelError } from './diagnostics.js';
import {
  assertFunction,
  assertExpansion,
  assertPipeline,
  type FunctionName,
  type FunctionInvocation,
  type FunctionResult,
  type PipelineInvocation,
} from '../compiler/templates/functions.js';
import type { ContextReference } from '../compiler/templates/context.js';
import {
  assertCollectionShape,
  type CollectionNode,
  type CollectionOperation,
} from '../compiler/templates/collections.js';

/** Scalar data representable as a Go template literal. */
export type ExpressionScalar = string | number | boolean | null;

/** Internal immutable syntax tree; nodes are constructed by the typed API. */
export type ExpressionNode =
  | Readonly<{ kind: 'literal'; value: ExpressionScalar }>
  | Readonly<{ kind: 'values' }>
  | Readonly<{ kind: 'binding'; id: symbol }>
  | Readonly<{ kind: 'field'; object: ExpressionNode; key: string }>
  | Readonly<{ kind: 'index'; collection: ExpressionNode; index: ExpressionNode }>
  | Readonly<{ kind: 'call'; name: FunctionName; args: readonly ExpressionNode[] }>
  | Readonly<{
      kind: 'pipeline';
      name: FunctionName;
      args: readonly ExpressionNode[];
      input: ExpressionNode;
    }>
  | Readonly<{ kind: 'context'; reference: ContextReference }>
  | Readonly<CollectionNode>;

const CONSTRUCT = Symbol('expression-construction');
let readOwnedExpression: (value: Expression<unknown>) => ExpressionNode;
let createBinding: <V>(id: symbol) => Expression<V>;
let createContext: <V>(reference: ContextReference) => Expression<V>;
let createCollection: <V>(
  operation: CollectionOperation,
  args: readonly Expression<unknown>[],
  keys: readonly string[],
) => Expression<V>;
let createCall: <V>(name: FunctionName, args: readonly Expression<unknown>[]) => Expression<V>;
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
    createContext = <V>(reference: ContextReference) =>
      new Expression<V>(CONSTRUCT, { kind: 'context', reference: Object.freeze(reference) });
    createCollection = <V>(
      operation: CollectionOperation,
      args: readonly Expression<unknown>[],
      keys: readonly string[],
    ) => {
      assertCollectionShape(operation, args.length, keys);
      return new Expression<V>(CONSTRUCT, {
        kind: 'collection',
        operation,
        args: Object.freeze(args.map(readExpression)),
        keys: Object.freeze([...keys]),
      });
    };
    createCall = <V>(name: FunctionName, args: readonly Expression<unknown>[]) =>
      Expression.#call<V>(name, args);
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

  /** Apply a typed Go pipeline stage; the preceding value is its last argument. */
  pipe<C extends PipelineInvocation<T>>(...call: C): Expression<FunctionResult<C[0]>> {
    const [name, ...args] = call;
    assertPipeline(name, args.length + 1);
    assertExpansion(name, [...args.map(readExpression), this.#node]);
    return new Expression<FunctionResult<C[0]>>(CONSTRUCT, {
      kind: 'pipeline',
      name,
      args: Object.freeze(args.map(readExpression)),
      input: this.#node,
    });
  }

  static #call<V>(name: FunctionName, args: readonly Expression<unknown>[]): Expression<V> {
    assertFunction(name, args.length);
    assertExpansion(name, args.map(readExpression));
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

/** Construct a fixed-signature deferred Helm function invocation. */
export function helmFunction<C extends FunctionInvocation>(
  ...call: C
): Expression<FunctionResult<C[0]>> {
  const [name, ...args] = call;
  if ((name as FunctionName) === 'eq') invalid();
  return createCall<FunctionResult<C[0]>>(name, args);
}

/** Require a value using Helm's nil/empty-string semantics, not general truthiness. */
export function helmRequired<T>(
  message: Expression<string>,
  value: Expression<T>,
): Expression<NonNullable<T>> {
  return createCall<NonNullable<T>>('required', [message, value]);
}

/** @internal Compiler-owned context nodes only, never an arbitrary source string. */
export function contextExpression<T>(reference: ContextReference): Expression<T> {
  return createContext<T>(reference);
}

/** @internal Construct a closed collection operation; never export this factory at the package root. */
export function collectionExpression<T>(
  operation: CollectionOperation,
  args: readonly Expression<unknown>[],
  keys: readonly string[] = [],
): Expression<T> {
  return createCollection<T>(operation, args, keys);
}

import { types } from 'node:util';
import { Expression, lexicalBinding, readExpression, type ExpressionNode } from './expressions.js';
import { TimonelError } from './diagnostics.js';

const CONSTRUCT = Symbol('template-construction');
// Module-local factory initialized by Template; no reflective public entry point
// accepts a caller-provided AST.
let readOwnedTemplate: (value: Template) => TemplateNode;
let createInvocation: (helper: HelperNode, argument: Expression<unknown>) => Template;
let createDefinition: (helper: HelperNode) => HelperDefinition;
let readDefinition: (value: HelperDefinition) => HelperNode;
let readHelper: <T>(value: TemplateHelper<T>) => HelperNode;

/** Internal helper definition, identified by object identity and qualified name. */
export interface HelperNode {
  readonly name: string;
  readonly argument: symbol;
  readonly body: readonly TemplateNode[];
}

/** Internal structured template operations; no node accepts raw template source. */
export type TemplateNode =
  | Readonly<{ kind: 'emit'; value: ExpressionNode }>
  | Readonly<{ kind: 'invoke'; helper: HelperNode; argument: ExpressionNode }>
  | Readonly<{
      kind: 'block';
      fallback: HelperNode;
      override: HelperNode | undefined;
      argument: ExpressionNode;
    }>
  | Readonly<{
      kind: 'let';
      value: ExpressionNode;
      binding: symbol;
      body: readonly TemplateNode[];
    }>
  | Readonly<{
      kind: 'if';
      condition: ExpressionNode;
      body: readonly TemplateNode[];
      otherwise: readonly TemplateNode[];
    }>
  | Readonly<{
      kind: 'range';
      collectionKind: 'array' | 'map';
      collection: ExpressionNode;
      key: symbol;
      item: symbol;
      body: readonly TemplateNode[];
      otherwise: readonly TemplateNode[];
    }>
  | Readonly<{
      kind: 'with';
      value: ExpressionNode;
      binding: symbol;
      body: readonly TemplateNode[];
      otherwise: readonly TemplateNode[];
    }>;

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function nodes(body: readonly Template[]): readonly TemplateNode[] {
  if (
    !Array.isArray(body) ||
    types.isProxy(body) ||
    Object.getPrototypeOf(body) !== Array.prototype ||
    Reflect.ownKeys(body).length !== body.length + 1
  )
    invalid();
  const result: TemplateNode[] = [];
  for (let index = 0; index < body.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(body, String(index));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    result.push(readOwnedTemplate(slot.value));
  }
  return Object.freeze(result);
}

/**
 * A structured Helm template fragment that emits data, never arbitrary source.
 *
 * @remarks
 * Fragments are composed at authoring time; conditions and loops execute only
 * during Helm rendering. Each emit action writes a JSON-compatible value.
 */
export class Template {
  readonly #node: TemplateNode;

  private constructor(token: typeof CONSTRUCT, node: TemplateNode) {
    if (token !== CONSTRUCT) invalid();
    this.#node = Object.freeze(node);
    Object.freeze(this);
  }

  /** Immutable internal syntax tree for compilation. */
  get ast(): TemplateNode {
    return this.#node;
  }

  /** Check whether a value was constructed by the structured template API. */
  static is(value: unknown): value is Template {
    return (
      typeof value === 'object' && value !== null && #node in value && value.#node !== undefined
    );
  }

  static {
    readOwnedTemplate = (value) => {
      if (typeof value !== 'object' || value === null || !(#node in value)) return invalid();
      return value.#node;
    };
    createInvocation = (helper, argument) =>
      new Template(CONSTRUCT, { kind: 'invoke', helper, argument: readExpression(argument) });
  }

  /**
   * Emit a value as JSON, which is also a YAML-compatible representation.
   * @param value - Deferred expression to render.
   */
  static emit(value: Expression<unknown>): Template {
    return new Template(CONSTRUCT, { kind: 'emit', value: readExpression(value) });
  }

  /**
   * Choose one of two template fragments using a deferred boolean.
   * @param condition - Helm-time boolean.
   * @param body - True branch.
   * @param otherwise - Optional false branch.
   */
  static when(
    condition: Expression<boolean>,
    body: readonly Template[],
    otherwise: readonly Template[] = [],
  ): Template {
    return new Template(CONSTRUCT, {
      kind: 'if',
      condition: readExpression(condition),
      body: nodes(body),
      otherwise: nodes(otherwise),
    });
  }

  /**
   * Iterate a deferred array with scoped, typed element and numeric index references.
   * @param collection - Array expression.
   * @param body - Authoring callback creating the body once.
   * @param otherwise - Optional fragment when Helm sees an empty collection.
   */
  static range<E>(
    collection: Expression<readonly E[]>,
    body: (item: Expression<E>, index: Expression<number>) => readonly Template[],
    otherwise: readonly Template[] = [],
  ): Template {
    const expression = readExpression(collection);
    const key = Symbol('index');
    const item = Symbol('item');
    return new Template(CONSTRUCT, {
      kind: 'range',
      collectionKind: 'array',
      collection: expression,
      key,
      item,
      body: nodes(body(lexicalBinding<E>(item), lexicalBinding<number>(key))),
      otherwise: nodes(otherwise),
    });
  }

  /**
   * Iterate a string-keyed map with typed values and key references.
   * @param collection - Deferred map.
   * @param body - Authoring callback for each Helm-time map entry.
   * @param otherwise - Optional empty-map branch.
   */
  static rangeMap<E>(
    collection: Expression<Readonly<Record<string, E>>>,
    body: (item: Expression<E>, key: Expression<string>) => readonly Template[],
    otherwise: readonly Template[] = [],
  ): Template {
    const expression = readExpression(collection);
    const key = Symbol('key');
    const item = Symbol('item');
    return new Template(CONSTRUCT, {
      kind: 'range',
      collectionKind: 'map',
      collection: expression,
      key,
      item,
      body: nodes(body(lexicalBinding<E>(item), lexicalBinding<string>(key))),
      otherwise: nodes(otherwise),
    });
  }

  /**
   * Render a named block with an explicit typed replacement, if supplied.
   * @param fallback - Default helper definition.
   * @param argument - Deferred input shared by both implementations.
   * @param replacement - Explicit override of the same input contract.
   * @remarks Go's block is define plus template. The compiler resolves the
   * replacement by identity rather than relying on ambiguous name shadowing.
   */
  static block<T>(
    fallback: TemplateHelper<T>,
    argument: Expression<T>,
    replacement?: TemplateHelper<T>,
  ): Template {
    const base = readHelper(fallback);
    const override = replacement === undefined ? undefined : readHelper(replacement);
    if (override !== undefined && override.name === base.name) invalid();
    return new Template(CONSTRUCT, {
      kind: 'block',
      fallback: base,
      override,
      argument: readExpression(argument),
    });
  }

  /**
   * Introduce a read-only lexical Helm variable within a structured body.
   * @param value - Deferred initializer evaluated once at render time.
   * @param body - Authoring callback with an explicit typed binding.
   */
  static let<V>(
    value: Expression<V>,
    body: (binding: Expression<V>) => readonly Template[],
  ): Template {
    const initializer = readExpression(value);
    const binding = Symbol('let');
    return new Template(CONSTRUCT, {
      kind: 'let',
      value: initializer,
      binding,
      body: nodes(body(lexicalBinding<V>(binding))),
    });
  }

  /**
   * Enter a new Helm with scope when its value is nonempty.
   * @param value - Deferred scope value.
   * @param body - Authoring callback receiving the scoped non-null value.
   * @param otherwise - Optional empty-value branch.
   */
  static with<V>(
    value: Expression<V>,
    body: (scope: Expression<NonNullable<V>>) => readonly Template[],
    otherwise: readonly Template[] = [],
  ): Template {
    const expression = readExpression(value);
    const binding = Symbol('with');
    return new Template(CONSTRUCT, {
      kind: 'with',
      value: expression,
      binding,
      body: nodes(body(lexicalBinding<NonNullable<V>>(binding))),
      otherwise: nodes(otherwise),
    });
  }
}

/**
 * An immutable, compiler-owned helper declaration for a native chart.
 * @remarks Obtain this declaration through TemplateHelper.definition().
 * No caller-provided template source or AST is accepted.
 */
export class HelperDefinition {
  readonly #helper: HelperNode;

  private constructor(token: typeof CONSTRUCT, helper: HelperNode) {
    if (token !== CONSTRUCT) invalid();
    this.#helper = helper;
    Object.freeze(this);
  }

  static {
    createDefinition = (helper) => new HelperDefinition(CONSTRUCT, helper);
    readDefinition = (value) => {
      if (typeof value !== 'object' || value === null || !(#helper in value)) return invalid();
      return value.#helper;
    };
  }

  /** The logical qualified helper name; native lowering derives a stable emitted name. */
  get name(): string {
    return this.#helper.name;
  }
}

/** @internal Read a genuine helper declaration without dispatching to getters. */
export function readHelperDefinition(value: HelperDefinition): HelperNode {
  return readDefinition(value);
}

/**
 * A reusable named Helm template with an explicit typed argument.
 *
 * @typeParam T - Input contract; an object can group multiple named inputs.
 * @remarks A helper renders fragments, not a JavaScript value. Its body has no
 * implicit access to caller variables or root values. Pass required data
 * explicitly. Runtime values supplied by external Helm overrides still
 * require schema validation.
 */
export class TemplateHelper<T> {
  // Invariant because helper inputs are consumed by the implementation.
  declare protected readonly argumentType: (value: T) => T;
  readonly #definition: HelperNode;

  static {
    readHelper = (value) => {
      if (typeof value !== 'object' || value === null || !(#definition in value)) return invalid();
      return value.#definition;
    };
  }

  /**
   * @param name - Qualified Helm template name, such as fleet.worker.
   * @param body - Authoring callback, invoked once with the scoped argument.
   * @throws TimonelError if the name or fragments are invalid.
   */
  constructor(name: string, body: (argument: Expression<T>) => readonly Template[]) {
    if (
      typeof name !== 'string' ||
      name.length > 255 ||
      !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(name) ||
      typeof body !== 'function'
    )
      invalid();
    const argument = Symbol('helper-argument');
    this.#definition = Object.freeze({
      name,
      argument,
      body: nodes(body(lexicalBinding<T>(argument))),
    });
    Object.freeze(this);
  }

  /**
   * Declare this helper on an explicit native chart, including a library chart.
   * @returns A branded definition retaining the exact helper identity.
   */
  definition(): HelperDefinition {
    return createDefinition(this.#definition);
  }

  /**
   * Invoke the helper with one expression of the declared input type.
   * @param argument - Explicit input, evaluated in the caller's lexical scope.
   * @returns A structured invocation fragment.
   * @throws TimonelError if the argument is absent, forged or the arity is wrong.
   */
  invoke(argument: Expression<T>): Template {
    if (arguments.length !== 1) invalid();
    return createInvocation(this.#definition, argument);
  }
}

/** @internal Read only compiler-owned template nodes. */
export function readTemplate(value: Template): TemplateNode {
  return readOwnedTemplate(value);
}

/** @internal Construct an invocation from the owned helper, not a caller override. */
export function readHelperInvocation<T>(
  helper: TemplateHelper<T>,
  argument: Expression<T>,
): TemplateNode {
  return readOwnedTemplate(createInvocation(readHelper(helper), argument));
}

/** @internal Snapshot a dense array of owned fragments without invoking accessors. */
export function readTemplates(value: readonly Template[]): readonly TemplateNode[] {
  return nodes(value);
}

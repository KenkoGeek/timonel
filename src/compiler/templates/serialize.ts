import { sha256 } from '../digest.js';
import { assertFunction, assertPipeline, assertExpansion } from './functions.js';
import { serializeCollection } from './collections.js';
import { serializeContext } from './context.js';
import { type ExpressionNode } from '../../contracts/expressions.js';
import {
  readTemplates,
  type Template,
  type HelperNode,
  type TemplateNode,
} from '../../contracts/template.js';
import { TimonelError } from '../../contracts/diagnostics.js';

interface Scope {
  readonly bindings: ReadonlyMap<symbol, string>;
  readonly rootValues: boolean;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

// Sprig date formatting silently uses time.Now for unsupported argument kinds.
function guardedFunctionArgument(name: string, index: number, value: string): string {
  // Sprig sortAlpha sorts []string in place. Never mutate a lexical binding
  // or the current chart's API version set through a read-only expression.
  if (name === 'sortAlpha' && index === 0) return '(mustDeepCopy ' + value + ')';
  const dateIndex =
    name === 'date' || name === 'dateInZone' || name === 'date_in_zone'
      ? 1
      : name === 'htmlDate' || name === 'htmlDateInZone'
        ? 0
        : -1;
  if (index !== dateIndex) return value;
  return (
    '(and (or (has (typeOf ' +
    value +
    ') (list "time.Time" "*time.Time" "int" "int32" "int64"))' +
    ' (fail "Timonel: expected Helm time or integer epoch")) ' +
    value +
    ')'
  );
}

function expression(node: ExpressionNode, scope: Scope): string {
  let remaining = 10000;
  function lower(value: ExpressionNode, depth: number): string {
    if (--remaining < 0 || depth > 128) invalid();
    const output = renderExpression(value, scope, (child) => lower(child, depth + 1));
    if (Buffer.byteLength(output, 'utf8') > 1024 * 1024) invalid();
    return output;
  }
  return lower(node, 0);
}

function renderExpression(
  node: ExpressionNode,
  scope: Scope,
  lower: (value: ExpressionNode) => string,
): string {
  switch (node.kind) {
    case 'literal':
      return node.value === null ? '(index (dict) "nil")' : JSON.stringify(node.value);
    case 'values':
      return scope.rootValues ? '$.Values' : invalid();
    case 'binding':
      return scope.bindings.get(node.id) ?? invalid();
    case 'field':
      return '(index ' + lower(node.object) + ' ' + JSON.stringify(node.key) + ')';
    case 'index':
      return '(index ' + lower(node.collection) + ' ' + lower(node.index) + ')';
    case 'call':
      assertFunction(node.name, node.args.length);
      assertExpansion(node.name, node.args);
      return (
        '(' +
        node.name +
        ' ' +
        node.args
          .map((arg, index) => guardedFunctionArgument(node.name, index, lower(arg)))
          .join(' ') +
        ')'
      );
    case 'pipeline':
      assertPipeline(node.name, node.args.length + 1);
      assertExpansion(node.name, [...node.args, node.input]);
      return (
        '(' +
        guardedFunctionArgument(node.name, node.args.length, lower(node.input)) +
        ' | ' +
        [
          node.name,
          ...node.args.map((arg, index) => guardedFunctionArgument(node.name, index, lower(arg))),
        ].join(' ') +
        ')'
      );
    case 'context':
      return scope.rootValues ? serializeContext(node.reference) : invalid();
    case 'collection':
      return serializeCollection(node, lower);
  }
}

/** Independently materializable Go-template definitions and body. */
export interface CompiledTemplateProgram {
  /** Named definitions; place these at template-file top level. */
  readonly definitions: string;
  /** Renderable body, without nested define actions. */
  readonly body: string;
}

/** @internal Native chart-wide identity registry for explicitly declared helpers. */
export type HelperRegistry = ReadonlyMap<string, HelperNode>;

// Native names are deterministic, qualified and isolated from ordinary
// imported helper names. Opaque imports remain trusted template code.
function helperName(helper: HelperNode, registry: HelperRegistry | undefined): string {
  return registry === undefined ? helper.name : 'timonel.native.' + sha256(helper.name).slice(7);
}

function booleanGuard(name: string, initializer: string): string {
  return (
    '{{ ' +
    name +
    ' := ' +
    initializer +
    ' }}' +
    '{{ if not (kindIs "bool" ' +
    name +
    ') }}{{ fail "Timonel: expected boolean condition" }}{{ end }}'
  );
}

class TemplateSerializer {
  readonly #registry: HelperRegistry | undefined;
  constructor(registry?: HelperRegistry) {
    this.#registry = registry;
  }
  #next = 0;
  readonly #helpers = new Map<string, HelperNode>();
  readonly #definitions: string[] = [];

  #binding(bindings: Map<symbol, string>, id: symbol): string {
    const name = '$tl' + this.#next++;
    bindings.set(id, name);
    return name;
  }

  #registerHelper(helper: HelperNode): void {
    if (this.#registry !== undefined) {
      if (this.#registry.get(helper.name) !== helper) invalid();
      return;
    }
    const existing = this.#helpers.get(helper.name);
    if (existing !== undefined) {
      if (existing !== helper) invalid();
      return;
    }
    this.#helpers.set(helper.name, helper);
    this.#definitions.push(this.definition(helper));
  }

  definition(helper: HelperNode): string {
    // Named Go templates do not inherit caller variables or the caller's dot.
    const bindings = new Map<symbol, string>();
    const argument = this.#binding(bindings, helper.argument);
    const body = this.render(helper.body, { bindings, rootValues: false });
    return (
      '{{ define ' +
      JSON.stringify(helperName(helper, this.#registry)) +
      ' }}' +
      '{{ ' +
      argument +
      ' := . }}' +
      body +
      '{{ end }}'
    );
  }

  #block(
    open: string,
    body: readonly TemplateNode[],
    otherwise: readonly TemplateNode[],
    scope: Scope,
    outer: Scope,
  ): string {
    return (
      open +
      this.render(body, scope) +
      (otherwise.length ? '{{ else }}' + this.render(otherwise, outer) : '') +
      '{{ end }}'
    );
  }

  render(nodes: readonly TemplateNode[], scope: Scope): string {
    return nodes
      .map((node) => {
        switch (node.kind) {
          case 'emit':
            return '{{ mustToJson ' + expression(node.value, scope) + ' }}\n';
          case 'invoke': {
            const argument = expression(node.argument, scope);
            this.#registerHelper(node.helper);
            return (
              '{{ template ' +
              JSON.stringify(helperName(node.helper, this.#registry)) +
              ' ' +
              argument +
              ' }}'
            );
          }
          case 'block': {
            this.#registerHelper(node.fallback);
            if (node.override !== undefined) this.#registerHelper(node.override);
            const selected = node.override ?? node.fallback;
            return (
              '{{ template ' +
              JSON.stringify(helperName(selected, this.#registry)) +
              ' ' +
              expression(node.argument, scope) +
              ' }}'
            );
          }
          case 'let': {
            const bindings = new Map(scope.bindings);
            const name = this.#binding(bindings, node.binding);
            return (
              '{{ ' +
              name +
              ' := ' +
              expression(node.value, scope) +
              ' }}' +
              this.render(node.body, { ...scope, bindings })
            );
          }
          case 'if': {
            const name = '$tl' + this.#next++;
            return (
              booleanGuard(name, expression(node.condition, scope)) +
              this.#block('{{ if ' + name + ' }}', node.body, node.otherwise, scope, scope)
            );
          }
          case 'range': {
            const bindings = new Map(scope.bindings);
            const key = this.#binding(bindings, node.key);
            const item = this.#binding(bindings, node.item);
            // Preserve Helm's nil/empty else branch, but reject a mismatched
            // runtime collection kind before binding typed keys or elements.
            const collection = '$tl' + this.#next++;
            const accepted =
              node.collectionKind === 'array'
                ? '(or (kindIs "slice" ' + collection + ') (kindIs "array" ' + collection + '))'
                : '(kindIs "map" ' + collection + ')';
            const guard =
              '{{ ' +
              collection +
              ' := ' +
              expression(node.collection, scope) +
              ' }}' +
              '{{ if not (or (kindIs "invalid" ' +
              collection +
              ') ' +
              accepted +
              ') }}{{ fail "Timonel: expected ' +
              node.collectionKind +
              ' collection" }}{{ end }}';
            const open = '{{ range ' + key + ', ' + item + ' := ' + collection + ' }}';
            return (
              guard + this.#block(open, node.body, node.otherwise, { ...scope, bindings }, scope)
            );
          }
          case 'with': {
            const bindings = new Map(scope.bindings);
            const name = this.#binding(bindings, node.binding);
            const open = '{{ with ' + name + ' := ' + expression(node.value, scope) + ' }}';
            return this.#block(open, node.body, node.otherwise, { ...scope, bindings }, scope);
          }
        }
      })
      .join('');
  }

  compile(nodes: readonly TemplateNode[]): CompiledTemplateProgram {
    const body = this.render(nodes, { bindings: new Map(), rootValues: true });
    return Object.freeze({ definitions: this.#definitions.join(''), body });
  }
}

/**
 * Compile structured fragments and referenced helpers.
 *
 * @param templates - Immutable authoring fragments.
 * @returns Deterministic top-level helper definitions and separate body.
 * @throws TimonelError for invalid input, escaped bindings, implicit helper
 * root references or conflicting helper names.
 */
export function compileTemplateProgram(templates: readonly Template[]): CompiledTemplateProgram {
  const nodes = readTemplates(templates);
  return new TemplateSerializer().compile(nodes);
}

/**
 * Lower structured fragments into complete top-level Helm Go-template source.
 *
 * @param templates - Immutable authoring fragments.
 * @returns Definitions followed by the body, with explicit lexical bindings.
 * @remarks To embed the body in another named template, use
 * compileTemplateProgram and place its definitions outside the enclosing body.
 * This output API never accepts arbitrary template source.
 */
export function serializeTemplates(templates: readonly Template[]): string {
  const program = compileTemplateProgram(templates);
  return program.definitions + program.body;
}

/** @internal Lower a validated scalar field with a Helm-time string check. */
export function serializeStringExpression(node: ExpressionNode): string {
  const value = expression(node, { bindings: new Map(), rootValues: true });
  return (
    '{{ $tlValue := ' +
    value +
    ' }}' +
    '{{ if not (kindIs "string" $tlValue) }}{{ fail "Timonel: expected string field" }}{{ end }}' +
    '{{ mustToJson $tlValue }}'
  );
}

/** @internal Emit the declarations of a single chart; calls resolve by identity. */
export function serializeOwnedHelpers(
  helpers: readonly HelperNode[],
  registry: HelperRegistry,
): string {
  const serializer = new TemplateSerializer(registry);
  return (
    [...helpers]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((helper) => serializer.definition(helper))
      .join('\n') + '\n'
  );
}

/** @internal Serialize an explicitly registered helper invocation as a JSON string. */
export function serializeHelperText(node: TemplateNode, registry: HelperRegistry): string {
  if (node.kind !== 'invoke' || registry.get(node.helper.name) !== node.helper) invalid();
  const argument = expression(node.argument, { bindings: new Map(), rootValues: true });
  return (
    '{{ mustToJson (include ' +
    JSON.stringify(helperName(node.helper, registry)) +
    ' ' +
    argument +
    ') }}'
  );
}

/** @internal Lower a resource condition without evaluating it in JavaScript. */
export function serializeResourceCondition(node: ExpressionNode, document: string): string {
  const condition = expression(node, { bindings: new Map(), rootValues: true });
  return booleanGuard('$tlCondition', condition) + '{{ if $tlCondition }}' + document + '{{ end }}';
}

/** @internal Select one typed string field value, evaluating only its selected branch. */
export function serializeConditionalString(
  condition: ExpressionNode,
  whenTrue: ExpressionNode,
  whenFalse: ExpressionNode,
): string {
  return (
    booleanGuard(
      '$tlFieldCondition',
      expression(condition, { bindings: new Map(), rootValues: true }),
    ) +
    '{{ if $tlFieldCondition }}' +
    serializeStringExpression(whenTrue) +
    '{{ else }}' +
    serializeStringExpression(whenFalse) +
    '{{ end }}'
  );
}

/** @internal Emit an owned string expression as inert NOTES text, not template source. */
export function serializeNoteText(node: ExpressionNode): string {
  const value = expression(node, { bindings: new Map(), rootValues: true });
  return (
    '{{ $tlNote := ' +
    value +
    ' }}{{ if not (kindIs "string" $tlNote) }}' +
    '{{ fail "Timonel: expected string note" }}{{ end }}{{ print $tlNote }}'
  );
}

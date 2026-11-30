import { type ExpressionNode } from '../../contracts/expressions.js';
import {
  readTemplate,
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

function expression(node: ExpressionNode, scope: Scope): string {
  switch (node.kind) {
    case 'literal':
      return node.value === null ? '(index (dict) "nil")' : JSON.stringify(node.value);
    case 'values':
      return scope.rootValues ? '$.Values' : invalid();
    case 'binding':
      return scope.bindings.get(node.id) ?? invalid();
    case 'field':
      return '(index ' + expression(node.object, scope) + ' ' + JSON.stringify(node.key) + ')';
    case 'index':
      return (
        '(index ' + expression(node.collection, scope) + ' ' + expression(node.index, scope) + ')'
      );
    case 'call':
      return '(' + node.name + ' ' + node.args.map((arg) => expression(arg, scope)).join(' ') + ')';
  }
}

/** Independently materializable Go-template definitions and body. */
export interface CompiledTemplateProgram {
  /** Named definitions; place these at template-file top level. */
  readonly definitions: string;
  /** Renderable body, without nested define actions. */
  readonly body: string;
}

class TemplateSerializer {
  #next = 0;
  readonly #helpers = new Map<string, HelperNode>();
  readonly #definitions: string[] = [];

  #binding(bindings: Map<symbol, string>, id: symbol): string {
    const name = '$tl' + this.#next++;
    bindings.set(id, name);
    return name;
  }

  #registerHelper(helper: HelperNode): void {
    const existing = this.#helpers.get(helper.name);
    if (existing !== undefined) {
      if (existing !== helper) invalid();
      return;
    }
    this.#helpers.set(helper.name, helper);
    // Named Go templates do not inherit caller variables or the caller's dot.
    const bindings = new Map<symbol, string>();
    const argument = this.#binding(bindings, helper.argument);
    const body = this.render(helper.body, { bindings, rootValues: false });
    this.#definitions.push(
      '{{ define ' +
        JSON.stringify(helper.name) +
        ' }}' +
        '{{ ' +
        argument +
        ' := . }}' +
        body +
        '{{ end }}',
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
            return '{{ template ' + JSON.stringify(node.helper.name) + ' ' + argument + ' }}';
          }
          case 'if':
            return this.#block(
              '{{ if ' + expression(node.condition, scope) + ' }}',
              node.body,
              node.otherwise,
              scope,
              scope,
            );
          case 'range': {
            const bindings = new Map(scope.bindings);
            const key = this.#binding(bindings, node.key);
            const item = this.#binding(bindings, node.item);
            const open =
              '{{ range ' + key + ', ' + item + ' := ' + expression(node.collection, scope) + ' }}';
            return this.#block(open, node.body, node.otherwise, { ...scope, bindings }, scope);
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
  if (!Array.isArray(templates)) return invalid();
  const nodes = Array.from(templates, readTemplate);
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

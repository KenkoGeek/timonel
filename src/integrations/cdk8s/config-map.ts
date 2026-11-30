import { ApiObject } from 'cdk8s';
import { types } from 'node:util';
import { KubeConfigMap } from './compat/index.js';
import {
  readExpression,
  type Expression,
  type ExpressionNode,
} from '../../contracts/expressions.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import { snapshotMapping, type ChartValues } from '../../contracts/chart-values.js';
import { canonicalJson } from '../../compiler/digest.js';
import {
  serializeStringExpression,
  serializeHelperText,
  serializeConditionalString,
  type HelperRegistry,
} from '../../compiler/templates/serialize.js';
import {
  readHelperInvocation,
  type TemplateHelper,
  type TemplateNode,
} from '../../contracts/template.js';

type Binding =
  | Readonly<{ kind: 'expression'; expression: ExpressionNode }>
  | Readonly<{ kind: 'helper'; invocation: TemplateNode }>
  | Readonly<{
      kind: 'conditional';
      condition: ExpressionNode;
      whenTrue: ExpressionNode;
      whenFalse: ExpressionNode;
    }>;
const fields = new WeakMap<ApiObject, ReadonlyMap<string, Binding>>();

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/**
 * Bind an existing ConfigMap data key to a deferred Helm string expression.
 * @param resource - A genuine generated Kubernetes ConfigMap in the caller's chart.
 * @param key - An existing, explicitly declared data key with a string default.
 * @param expression - Typed string expression evaluated during Helm rendering.
 * @throws TimonelError for unsupported resources, invalid keys or duplicate bindings.
 * @remarks Does not create or mutate resources, accept raw template source, or
 * evaluate Helm at authoring time. Compilation checks the original data key;
 * Helm rejects a non-string expression result before emitting the manifest.
 */
export function bindConfigMapData(
  resource: KubeConfigMap,
  key: string,
  expression: Expression<string>,
): void {
  register(resource, key, { kind: 'expression', expression: readExpression(expression) });
}

/**
 * Bind a declared ConfigMap string field to the textual result of a typed helper.
 * @param resource - Existing generated ConfigMap.
 * @param key - Declared string key.
 * @param helper - Helper explicitly owned by a native chart in the compiled tree.
 * @param argument - Deferred typed input.
 * @remarks Includes the helper output as data, never as executable template source.
 */
export function bindConfigMapHelper<T>(
  resource: KubeConfigMap,
  key: string,
  helper: TemplateHelper<T>,
  argument: Expression<T>,
): void {
  register(resource, key, { kind: 'helper', invocation: readHelperInvocation(helper, argument) });
}

/**
 * Choose the value of an existing ConfigMap string key at Helm render time.
 * @param resource - Existing generated ConfigMap.
 * @param key - Declared string key.
 * @param condition - Deferred boolean condition.
 * @param whenTrue - String expression for the true branch.
 * @param whenFalse - String expression for the false branch.
 */
export function bindConditionalConfigMapData(
  resource: KubeConfigMap,
  key: string,
  condition: Expression<boolean>,
  whenTrue: Expression<string>,
  whenFalse: Expression<string>,
): void {
  register(resource, key, {
    kind: 'conditional',
    condition: readExpression(condition),
    whenTrue: readExpression(whenTrue),
    whenFalse: readExpression(whenFalse),
  });
}

function register(resource: KubeConfigMap, key: string, node: Binding): void {
  if (
    typeof resource !== 'object' ||
    resource === null ||
    types.isProxy(resource) ||
    !ApiObject.isApiObject(resource) ||
    Object.getPrototypeOf(resource) !== KubeConfigMap.prototype ||
    typeof key !== 'string' ||
    key.length > 253 ||
    !/^[A-Za-z0-9._-]+$/.test(key)
  )
    return invalid();
  const previous = fields.get(resource);
  if (previous?.has(key)) return invalid();
  const next = new Map(previous);
  next.set(key, node);
  fields.set(resource, next);
}

function print(value: string): string {
  return '{{ print ' + JSON.stringify(value) + ' }}';
}

/** @internal Lower only registered ConfigMap data fields, never caller source. */
export function renderBoundConfigMap(
  source: ApiObject,
  resource: ChartValues,
  registry: HelperRegistry,
): string | undefined {
  const bindings = fields.get(source);
  if (bindings === undefined) return undefined;
  if (resource.apiVersion !== 'v1' || resource.kind !== 'ConfigMap') return invalid();
  const data = snapshotMapping(resource.data);
  for (const key of bindings.keys()) {
    if (!Object.hasOwn(data, key) || typeof data[key] !== 'string') return invalid();
  }
  const rendered = Object.keys(data)
    .sort()
    .map((key) => {
      const prefix = print(JSON.stringify(key) + ':');
      const expression = bindings.get(key);
      const value = data[key];
      if (typeof value !== 'string') return invalid();
      return (
        prefix +
        (expression === undefined
          ? print(canonicalJson(value))
          : expression.kind === 'expression'
            ? serializeStringExpression(expression.expression)
            : expression.kind === 'helper'
              ? serializeHelperText(expression.invocation, registry)
              : serializeConditionalString(
                  expression.condition,
                  expression.whenTrue,
                  expression.whenFalse,
                ))
      );
    });
  return (
    print('{') +
    Object.keys(resource)
      .sort()
      .map((key) => {
        const value = resource[key];
        if (value === undefined) return invalid();
        return (
          print(JSON.stringify(key) + ':') +
          (key === 'data'
            ? print('{') + rendered.join(print(',')) + print('}')
            : print(canonicalJson(value)))
        );
      })
      .join(print(',')) +
    print('}')
  );
}

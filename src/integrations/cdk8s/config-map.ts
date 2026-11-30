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
import { serializeStringExpression } from '../../compiler/templates/serialize.js';

const fields = new WeakMap<ApiObject, ReadonlyMap<string, ExpressionNode>>();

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
  const node = readExpression(expression);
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
export function renderBoundConfigMap(source: ApiObject, resource: ChartValues): string | undefined {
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
          : serializeStringExpression(expression))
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

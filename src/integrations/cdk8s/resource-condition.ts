import { ApiObject } from 'cdk8s';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import {
  readExpression,
  type Expression,
  type ExpressionNode,
} from '../../contracts/expressions.js';
import { serializeResourceCondition } from '../../compiler/templates/serialize.js';

const conditions = new WeakMap<ApiObject, ExpressionNode>();

/**
 * Conditionally emit an existing typed cdk8s resource at Helm render time.
 * @param resource - Caller-owned resource, subject to normal typed admission.
 * @param condition - Deferred boolean expression in the resource's chart context.
 * @remarks Does not suppress synthesis or schema validation, create resources,
 * mutate the construct tree, or accept raw template source.
 */
export function conditionResource(resource: ApiObject, condition: Expression<boolean>): void {
  if (
    typeof resource !== 'object' ||
    resource === null ||
    types.isProxy(resource) ||
    !(resource instanceof ApiObject) ||
    !ApiObject.isApiObject(resource) ||
    conditions.has(resource)
  )
    throw new TimonelError('INVALID_INPUT');
  conditions.set(resource, readExpression(condition));
}

/** @internal Wrap a compiler-owned document with its registered condition. */
export function renderConditionalResource(resource: ApiObject, document: string): string {
  const condition = conditions.get(resource);
  return condition === undefined ? document : serializeResourceCondition(condition, document);
}

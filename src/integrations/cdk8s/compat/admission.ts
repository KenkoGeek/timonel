import { ApiObject, Chart } from 'cdk8s';
import { types } from 'node:util';
import * as bindings from 'cdk8s-plus-34/lib/imports/k8s.js';
import { customResourceAdmission } from '../custom-resource.js';
import { TimonelError } from '../../../contracts/diagnostics.js';

// Only actual generated Kubernetes resource prototypes from the pinned bridge.
// A matching kind/name or an arbitrary subclass is not proof of typed origin.
const baseSerializer = ApiObject.prototype.toJson;
interface BuiltinAdmission {
  readonly method: unknown;
  readonly apiVersion: string;
  readonly kind: string;
}
const admitted = new Map<object, BuiltinAdmission>();
for (const binding of Object.values(bindings)) {
  if (typeof binding !== 'function') continue;
  const prototype: unknown = binding.prototype;
  if (
    typeof prototype !== 'object' ||
    prototype === null ||
    Object.getPrototypeOf(prototype) !== ApiObject.prototype
  )
    continue;
  const method = Object.getOwnPropertyDescriptor(prototype, 'toJson');
  const gvk: unknown = Object.getOwnPropertyDescriptor(binding, 'GVK')?.value;
  if (
    method &&
    typeof method.value === 'function' &&
    gvk !== null &&
    typeof gvk === 'object' &&
    'apiVersion' in gvk &&
    'kind' in gvk &&
    typeof gvk.apiVersion === 'string' &&
    typeof gvk.kind === 'string'
  )
    admitted.set(
      prototype,
      Object.freeze({ method: method.value, apiVersion: gvk.apiVersion, kind: gvk.kind }),
    );
}

/** @internal Reject generic resources and caller-controlled synthesis methods. */
export function assertTypedResources(chart: Chart): readonly ApiObject[] {
  if (ApiObject.prototype.toJson !== baseSerializer) throw new TimonelError('INVALID_INPUT');
  const resources: ApiObject[] = [];
  for (const resource of chart.node.findAll()) {
    if (!ApiObject.isApiObject(resource) || Chart.of(resource) !== chart) continue;
    const prototype: object = Object.getPrototypeOf(resource);
    const custom = customResourceAdmission(resource);
    const builtin = admitted.get(prototype);
    const method = custom?.method ?? builtin?.method;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'toJson');
    const patches = Object.getOwnPropertyDescriptor(resource, 'patches');
    if (
      types.isProxy(resource) ||
      method === undefined ||
      (custom === undefined &&
        (builtin === undefined ||
          builtin.apiVersion !== resource.apiVersion ||
          builtin.kind !== resource.kind)) ||
      Object.getPrototypeOf(prototype) !== ApiObject.prototype ||
      (custom !== undefined && custom.prototype !== prototype) ||
      descriptor?.value !== method ||
      Object.hasOwn(resource, 'toJson') ||
      !patches ||
      !Array.isArray(patches.value) ||
      patches.value.length !== 0
    )
      throw new TimonelError('INVALID_INPUT');
    resources.push(resource);
  }
  return Object.freeze(resources);
}

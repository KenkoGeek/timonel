import { ApiObject, Chart } from 'cdk8s';
import type { Construct } from 'constructs';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import { ValueSchema } from '../../type-system/schema.js';

/** Explicit schema of the complete synthesized custom resource, including metadata. */
export interface CustomResourceOptions {
  /** Kubernetes API group and version, such as widgets.example.org/v1. */
  readonly apiVersion: string;
  /** Kubernetes resource kind. */
  readonly kind: string;
  /** Complete supported schema of the synthesized JSON resource. */
  readonly schema: ValueSchema;
}

/** @internal Exact instance admission, never a global kind allowlist. */
export interface CustomResourceAdmission extends CustomResourceOptions {
  readonly prototype: object;
  readonly method: unknown;
}

const admissions = new WeakMap<ApiObject, CustomResourceAdmission>();

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/** @internal Retrieve a resource's immutable admission, if explicitly constructed. */
export function customResourceAdmission(resource: ApiObject): CustomResourceAdmission | undefined {
  return admissions.get(resource);
}

type TypedProps<P extends object> = string extends keyof P
  ? never
  : number extends keyof P
    ? never
    : keyof P extends never
      ? never
      : P;

/**
 * Bind an external generated cdk8s resource constructor to a complete schema.
 * @typeParam P - Explicit generated constructor props, not an open record.
 * @typeParam R - Exact generated resource class.
 * @param Resource - Generated direct ApiObject subclass with its own serializer.
 * @param options - Pinned resource identity and complete schema.
 * @returns A factory preserving the constructor's props and resource type.
 * @throws TimonelError for incomplete schemas, generic classes or invalid identities.
 * @remarks The factory admits only the exact instances it creates. Compilation
 * validates each synthesized resource against the supplied schema, after cdk8s
 * resolution. The schema and generated class are trusted authoring inputs;
 * this is not a JavaScript sandbox or Kubernetes admission controller.
 */
export function defineCustomResource<P extends object, R extends ApiObject>(
  Resource: new (scope: Construct, id: string, props: P) => R,
  options: CustomResourceOptions & (TypedProps<P> extends never ? never : object),
): (scope: Construct, id: string, props: P) => R {
  if (
    typeof Resource !== 'function' ||
    types.isProxy(Resource) ||
    typeof options !== 'object' ||
    options === null ||
    types.isProxy(options) ||
    (Object.getPrototypeOf(options) !== Object.prototype &&
      Object.getPrototypeOf(options) !== null) ||
    Reflect.ownKeys(options).length !== 3 ||
    ['apiVersion', 'kind', 'schema'].some((key) => {
      const slot = Object.getOwnPropertyDescriptor(options, key);
      return !slot?.enumerable || !Object.hasOwn(slot, 'value');
    })
  )
    return invalid();
  const prototype: unknown = Resource.prototype;
  if (
    typeof prototype !== 'object' ||
    prototype === null ||
    Object.getPrototypeOf(prototype) !== ApiObject.prototype
  )
    return invalid();
  const method = Object.getOwnPropertyDescriptor(prototype, 'toJson')?.value;
  if (typeof method !== 'function') return invalid();
  const { apiVersion, kind, schema } = options;
  if (
    typeof apiVersion !== 'string' ||
    !/^[a-z0-9.-]+\/[a-z0-9]+$/.test(apiVersion) ||
    typeof kind !== 'string' ||
    !/^[A-Z][A-Za-z0-9]*$/.test(kind) ||
    !ValueSchema.is(schema) ||
    schema.unknownRegions.length !== 0 ||
    schema.root.kind !== 'typed' ||
    schema.root.types.length !== 1 ||
    schema.root.types[0] !== 'object' ||
    schema.root.additionalProperties !== false
  )
    return invalid();
  const admission = Object.freeze({ apiVersion, kind, schema, prototype, method });
  return (scope, id, props) => {
    const resource = new Resource(scope, id, props);
    if (
      types.isProxy(resource) ||
      Object.getPrototypeOf(resource) !== prototype ||
      !ApiObject.isApiObject(resource) ||
      resource.apiVersion !== apiVersion ||
      resource.kind !== kind ||
      resource.chart !== Chart.of(scope)
    )
      return invalid();
    admissions.set(resource, admission);
    return resource;
  };
}

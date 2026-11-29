import { TimonelError } from './diagnostics.js';
import { types } from 'node:util';
import type { Component } from './voyage.js';

/** Direction of a component endpoint. */
export type PortDirection = 'input' | 'output';
/** Whether an endpoint may carry sensitive data. */
export type PortSensitivity = 'public' | 'secret';
/** Whether a port must be available. */
export type PortPresence = 'required' | 'optional';

/** Declarative port metadata; no actual payload is stored. */
export interface PortOptions<
  T extends string,
  D extends PortDirection,
  S extends PortSensitivity,
  P extends PortPresence,
> {
  /** Unique endpoint name within its component and direction. */
  readonly name: string;
  /** Explicit semantic type identifier shared by compatible endpoints. */
  readonly type: T;
  /** Endpoint direction. */
  readonly direction: D;
  /** Confidentiality classification. */
  readonly sensitivity: S;
  /** Availability requirement or output guarantee. */
  readonly presence: P;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function identifier(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 127 &&
    !/[^a-z0-9.-]/.test(value) &&
    /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(value)
  );
}

/** Immutable endpoint contract with literal semantic type and sensitivity parameters. */
export class PortContract<
  T extends string = string,
  D extends PortDirection = PortDirection,
  S extends PortSensitivity = PortSensitivity,
  P extends PortPresence = PortPresence,
> {
  readonly #validated = true;
  /** Endpoint name. */
  readonly name: string;
  /** Semantic type identifier. */
  readonly type: T;
  /** Input or output direction. */
  readonly direction: D;
  /** Confidentiality classification. */
  readonly sensitivity: S;
  /** Declared availability. */
  readonly presence: P;

  /**
   * Create a validated contract, without reading or storing a payload.
   * @param options - Explicit endpoint metadata.
   * @throws TimonelError for malformed identifiers or classifications.
   */
  constructor(options: PortOptions<T, D, S, P>) {
    if (typeof options !== 'object' || options === null || types.isProxy(options)) invalid();
    const proto: unknown = Object.getPrototypeOf(options);
    if (proto !== Object.prototype && proto !== null) invalid();
    const keys = ['name', 'type', 'direction', 'sensitivity', 'presence'];
    if (Reflect.ownKeys(options).length !== keys.length) invalid();
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(options, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    }
    if (
      !identifier(options.name) ||
      !identifier(options.type) ||
      (options.direction !== 'input' && options.direction !== 'output') ||
      (options.sensitivity !== 'public' && options.sensitivity !== 'secret') ||
      (options.presence !== 'required' && options.presence !== 'optional')
    )
      invalid();
    this.name = options.name;
    this.type = options.type;
    this.direction = options.direction;
    this.sensitivity = options.sensitivity;
    this.presence = options.presence;
    Object.freeze(this);
  }

  /** Check the private validation brand. */
  static is(value: unknown): value is PortContract {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }
}

/** Identifies a port on the exact caller-owned component, not just a matching ID. */
export interface PortEndpoint<P extends PortContract = PortContract> {
  /** Component that declared this port. */
  readonly component: Component;
  /** Validated endpoint contract. */
  readonly port: P;
}

/** Immutable serializable endpoint metadata; no component or payload is retained. */
export interface BoundPort<P extends PortContract = PortContract> {
  /** Stable component identity. */
  readonly componentId: string;
  /** Declared port contract. */
  readonly port: P;
}

/** Compatible destination for a declared output type, sensitivity and availability. */
export type CompatibleInput<
  T extends string,
  S extends PortSensitivity,
  P extends PortPresence,
> = PortEndpoint<
  PortContract<
    NoInfer<T>,
    'input',
    'secret' extends NoInfer<S> ? 'secret' : PortSensitivity,
    'optional' extends NoInfer<P> ? 'optional' : PortPresence
  >
>;

/** @internal Validate a plain endpoint without invoking accessors or proxies. */
export function checkEndpoint(endpoint: PortEndpoint): void {
  if (typeof endpoint !== 'object' || endpoint === null || types.isProxy(endpoint)) invalid();
  const prototype: unknown = Object.getPrototypeOf(endpoint);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  if (Reflect.ownKeys(endpoint).length !== 2) invalid();
  for (const key of ['component', 'port']) {
    const descriptor = Object.getOwnPropertyDescriptor(endpoint, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  }
  if (!PortContract.is(endpoint.port)) invalid();
}

const BINDING = Symbol('binding');

/** Immutable connection between a producing output and a consuming input. */
export class Binding {
  readonly #validated = true;

  /** Distinguish validated bindings from structural lookalikes. */
  static is(value: unknown): value is Binding {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }

  /** Source output endpoint metadata. */
  readonly output: BoundPort<PortContract<string, 'output'>>;
  /** Destination input endpoint metadata. */
  readonly input: BoundPort<PortContract<string, 'input'>>;

  private constructor(
    token: typeof BINDING,
    output: BoundPort<PortContract<string, 'output'>>,
    input: BoundPort<PortContract<string, 'input'>>,
  ) {
    if (token !== BINDING) invalid();
    this.output = Object.freeze({
      componentId: output.componentId,
      port: new PortContract({
        name: output.port.name,
        type: output.port.type,
        direction: output.port.direction,
        sensitivity: output.port.sensitivity,
        presence: output.port.presence,
      }),
    });
    this.input = Object.freeze({
      componentId: input.componentId,
      port: new PortContract({
        name: input.port.name,
        type: input.port.type,
        direction: input.port.direction,
        sensitivity: input.port.sensitivity,
        presence: input.port.presence,
      }),
    });
    Object.freeze(this);
  }

  /**
   * Validate compatibility of declared output and input metadata.
   * @remarks Use Voyage.connect to validate ownership and register the binding.
   * This operation does not read values or modify a component registry.
   * @throws TimonelError for malformed or incompatible endpoints.
   */
  static create<T extends string, S extends PortSensitivity, P extends PortPresence>(
    output: BoundPort<PortContract<T, 'output', S, P>>,
    input: BoundPort<CompatibleInput<T, S, P>['port']>,
  ): Binding {
    for (const endpoint of [output, input]) {
      if (typeof endpoint !== 'object' || endpoint === null || types.isProxy(endpoint)) invalid();
      const prototype: unknown = Object.getPrototypeOf(endpoint);
      if (prototype !== Object.prototype && prototype !== null) invalid();
      if (Reflect.ownKeys(endpoint).length !== 2) invalid();
      for (const key of ['componentId', 'port']) {
        const descriptor = Object.getOwnPropertyDescriptor(endpoint, key);
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
      }
      if (
        !PortContract.is(endpoint.port) ||
        !identifier(endpoint.componentId) ||
        endpoint.componentId.length > 63 ||
        endpoint.componentId.includes('.')
      )
        invalid();
    }
    if (output.port.direction !== 'output' || input.port.direction !== 'input')
      throw new TimonelError('PORT_DIRECTION_MISMATCH');
    if (output.port.type !== input.port.type) throw new TimonelError('PORT_TYPE_MISMATCH');
    if (output.port.sensitivity === 'secret' && input.port.sensitivity !== 'secret')
      throw new TimonelError('PORT_SENSITIVITY_MISMATCH');
    if (output.port.presence === 'optional' && input.port.presence === 'required')
      throw new TimonelError('PORT_PRESENCE_MISMATCH');
    return new Binding(BINDING, output, input);
  }
}

import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { types } from 'node:util';
import { ChartDefinition } from './chart.js';
import { TimonelError } from './diagnostics.js';
import {
  Binding,
  PortContract,
  checkEndpoint,
  type PortEndpoint,
  type CompatibleInput,
  type PortSensitivity,
  type PortPresence,
} from './ports.js';

/** Native component definition. Resource ownership stays with the supplied chart. */
export interface ComponentOptions {
  /** Stable identity within a voyage, independent of construct paths. */
  readonly id: string;
  /** Immutable native Helm chart definition, including defaults and dependencies. */
  readonly chart: ChartDefinition;
  /** Existing cdk8s chart in a caller-owned App; omit for a metadata-only chart. */
  readonly resources?: Chart;
  /** Declared input and output contracts, snapshotted at construction. */
  readonly ports?: readonly PortContract[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function validateIdentity(value: unknown): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 63 ||
    /[^a-z0-9-]/.test(value) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  )
    invalid();
}

function validateOptions(options: ComponentOptions): void {
  if (typeof options !== 'object' || options === null || types.isProxy(options)) invalid();
  const prototype: unknown = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  for (const key of Reflect.ownKeys(options)) {
    if (key !== 'id' && key !== 'chart' && key !== 'resources' && key !== 'ports') invalid();
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  }
  if (!Object.hasOwn(options, 'id') || !Object.hasOwn(options, 'chart')) invalid();
}

function snapshotPorts(ports: readonly PortContract[]): readonly PortContract[] {
  if (
    !Array.isArray(ports) ||
    types.isProxy(ports) ||
    Object.getPrototypeOf(ports) !== Array.prototype ||
    Reflect.ownKeys(ports).length !== ports.length + 1
  )
    invalid();
  const result: PortContract[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < ports.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(ports, String(i));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    const port: unknown = descriptor.value;
    if (!PortContract.is(port)) invalid();
    const key = port.direction + ':' + port.name;
    if (seen.has(key)) throw new TimonelError('PORT_DUPLICATE');
    seen.add(key);
    result.push(port);
  }
  return Object.freeze(result);
}

function validateResources(resources: Chart): void {
  if (types.isProxy(resources) || !Construct.isConstruct(resources) || !Chart.isChart(resources))
    invalid();
  try {
    if (!(App.of(resources) instanceof App)) invalid();
  } catch {
    invalid();
  }
}

/**
 * An explicitly identified native Helm component.
 * @remarks The definition is immutable; the existing cdk8s tree remains
 * owned and editable by its author. Construct paths and resource identities
 * are not rewritten. Imported components will require verified source contracts.
 */
export class Component {
  readonly #validated = true;

  /** Stable component identity within a voyage. */
  readonly id: string;
  /** Native Helm chart definition. */
  readonly chart: ChartDefinition;
  /** The exact existing cdk8s chart, if supplied. */
  readonly resources: Chart | undefined;
  /** Immutable declared port contracts. */
  readonly ports: readonly PortContract[];

  /**
   * Associate a native chart definition with an existing resource chart.
   * @param options - Explicit identity, native definition and optional resources.
   * @throws TimonelError if identity, chart or resource scope is invalid.
   */
  constructor(options: ComponentOptions) {
    validateOptions(options);
    validateIdentity(options.id);
    if (!ChartDefinition.is(options.chart)) invalid();
    const resources = Object.hasOwn(options, 'resources') ? options.resources : undefined;
    if (resources !== undefined) {
      validateResources(resources);
      if (options.chart.kind === 'library') invalid();
    }
    this.id = options.id;
    this.chart = options.chart;
    this.resources = resources;
    this.ports = snapshotPorts(
      Object.hasOwn(options, 'ports') && options.ports !== undefined ? options.ports : [],
    );
    Object.freeze(this);
  }

  /**
   * Obtain a typed endpoint for a port declared on this component.
   * @param port - Exact immutable port contract declared at construction.
   * @returns A frozen endpoint retaining the original literal port types.
   * @throws TimonelError if the port is not declared by this component.
   */
  endpoint<P extends PortContract>(port: P): PortEndpoint<P> {
    if (!PortContract.is(port) || !this.ports.includes(port))
      throw new TimonelError('PORT_ENDPOINT_UNKNOWN');
    return Object.freeze({ component: this, port });
  }

  /**
   * Check the validated component brand rather than structural resemblance.
   * @param value - Candidate component.
   * @returns True for an actual validated component instance.
   */
  static is(value: unknown): value is Component {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }
}

/**
 * A named grouping of native components, without a synthetic construct scope.
 * @remarks Registration is explicit and preserves insertion order. A voyage
 * does not synthesize, reparent, create or deploy Kubernetes resources.
 * Graph ordering, payload resolution and environment overlays are later stages.
 */
export class Voyage {
  readonly #components = new Map<string, Component>();
  readonly #resourceCharts = new Set<Chart>();
  readonly #bindings = new Map<string, Binding>();

  /** Stable voyage identity. */
  readonly name: string;

  /**
   * Initialize an empty voyage.
   * @param name - Lowercase alphanumeric/hyphen identity of at most 63 characters.
   * @throws TimonelError for an invalid name.
   */
  constructor(name: string) {
    validateIdentity(name);
    this.name = name;
    Object.freeze(this);
  }

  /**
   * Register a component exactly once by identity and resource chart.
   * @param component - Previously validated native component.
   * @returns The same component instance for further typed composition.
   * @throws TimonelError for invalid components or duplicate registration.
   * @remarks A rejected addition does not modify the voyage.
   */
  add<C extends Component>(component: C): C {
    if (!Component.is(component)) invalid();
    if (
      this.#components.has(component.id) ||
      (component.resources !== undefined && this.#resourceCharts.has(component.resources))
    ) {
      throw new TimonelError('BLOCKING_FINDING');
    }
    this.#components.set(component.id, component);
    if (component.resources !== undefined) this.#resourceCharts.add(component.resources);
    return component;
  }

  /**
   * Register a compatible output-to-input binding between declared ports.
   * @param output - Endpoint on the registered producing component.
   * @param input - Compatible endpoint on the registered consuming component.
   * @returns Immutable binding metadata, without values or credentials.
   * @throws TimonelError for unknown endpoints, incompatible contracts or a
   * previously bound input. Rejected connections do not change the registry.
   */
  connect<T extends string, S extends PortSensitivity, P extends PortPresence>(
    output: PortEndpoint<PortContract<T, 'output', S, P>>,
    input: CompatibleInput<T, S, P>,
  ): Binding {
    for (const endpoint of [output, input]) {
      checkEndpoint(endpoint);
      if (
        !Component.is(endpoint.component) ||
        this.#components.get(endpoint.component.id) !== endpoint.component ||
        !endpoint.component.ports.includes(endpoint.port)
      )
        throw new TimonelError('PORT_ENDPOINT_UNKNOWN');
    }
    const binding = Binding.create(
      { componentId: output.component.id, port: output.port },
      { componentId: input.component.id, port: input.port },
    );
    const key = binding.input.componentId + ':' + binding.input.port.name;
    if (this.#bindings.has(key)) throw new TimonelError('PORT_INPUT_ALREADY_BOUND');
    this.#bindings.set(key, binding);
    return binding;
  }

  /** Return a frozen snapshot of registered bindings in insertion order. */
  get bindings(): readonly Binding[] {
    return Object.freeze(Array.from(this.#bindings.values()));
  }

  /** Validate that every declared required input has a registered binding. */
  validateBindings(): void {
    for (const component of this.#components.values()) {
      for (const port of component.ports) {
        if (
          port.direction === 'input' &&
          port.presence === 'required' &&
          !this.#bindings.has(component.id + ':' + port.name)
        ) {
          throw new TimonelError('PORT_REQUIRED_INPUT_MISSING');
        }
      }
    }
  }

  /**
   * Obtain an immutable snapshot of components in registration order.
   * @returns A fresh, frozen array; later additions do not change this snapshot.
   */
  get components(): readonly Component[] {
    return Object.freeze(Array.from(this.#components.values()));
  }

  /**
   * Find a component by exact stable identity.
   * @param id - Valid component identity.
   * @returns Registered component or undefined if absent.
   */
  get(id: string): Component | undefined {
    validateIdentity(id);
    return this.#components.get(id);
  }
}

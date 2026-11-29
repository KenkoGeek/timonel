import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { types } from 'node:util';
import { ChartDefinition } from './chart.js';
import { TimonelError } from './diagnostics.js';

/** Native component definition. Resource ownership stays with the supplied chart. */
export interface ComponentOptions {
  /** Stable identity within a voyage, independent of construct paths. */
  readonly id: string;
  /** Immutable native Helm chart definition, including defaults and dependencies. */
  readonly chart: ChartDefinition;
  /** Existing cdk8s chart in a caller-owned App; omit for a metadata-only chart. */
  readonly resources?: Chart;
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
    if (key !== 'id' && key !== 'chart' && key !== 'resources') invalid();
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  }
  if (!Object.hasOwn(options, 'id') || !Object.hasOwn(options, 'chart')) invalid();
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
    Object.freeze(this);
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
 * Binding resolution, graph ordering and environment overlays are later stages.
 */
export class Voyage {
  readonly #components = new Map<string, Component>();
  readonly #resourceCharts = new Set<Chart>();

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

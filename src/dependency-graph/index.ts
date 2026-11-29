import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import { Binding, type BoundPort, type PortContract } from '../contracts/ports.js';
import { Component } from '../contracts/voyage.js';

/** Directed dependency: the producer must precede the consumer. */
export interface DependencyEdge {
  /** Stable ID of the producing component. */
  readonly producer: string;
  /** Stable ID of the consuming component. */
  readonly consumer: string;
}

interface Vertex {
  readonly component: Component;
  readonly ports: ReadonlyMap<string, PortContract>;
  readonly consumers: Set<string>;
  degree: number;
}

function snapshot<T>(input: readonly T[], validate: (value: unknown) => value is T): T[] {
  if (
    types.isProxy(input) ||
    !Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Array.prototype ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    throw new TimonelError('INVALID_INPUT');
  const result: T[] = [];
  for (let i = 0; i < input.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw new TimonelError('INVALID_INPUT');
    const value: unknown = descriptor.value;
    if (!validate(value)) throw new TimonelError('INVALID_INPUT');
    result.push(value);
  }
  return result;
}

function endpointVertex(endpoint: BoundPort, vertices: ReadonlyMap<string, Vertex>): Vertex {
  const vertex = vertices.get(endpoint.componentId);
  const port = vertex?.ports.get(endpoint.port.direction + ':' + endpoint.port.name);
  if (!vertex || !port) throw new TimonelError('GRAPH_ENDPOINT_UNKNOWN');
  if (
    port.type !== endpoint.port.type ||
    port.presence !== endpoint.port.presence ||
    port.sensitivity !== endpoint.port.sensitivity
  )
    throw new TimonelError('GRAPH_ENDPOINT_CONTRACT_MISMATCH');
  return vertex;
}

/**
 * Validated snapshot of component dependencies.
 *
 * @remarks Nodes use stable component IDs, not construct paths. Multiple
 * port bindings between two components form one edge. Disconnected nodes
 * are included. The graph never synthesizes resources or evaluates payloads.
 * Registration order cannot affect the resulting node, edge or traversal order.
 * The caller-owned resource trees themselves remain mutable.
 */
export class DependencyGraph {
  /** All components, sorted by stable ID. */
  readonly nodes: readonly Component[];
  /** Unique edges, sorted by producer then consumer ID. */
  readonly edges: readonly DependencyEdge[];
  /** Deterministic producer-before-consumer order. */
  readonly order: readonly Component[];

  /**
   * Validate and order a snapshot of components and bindings.
   * @param components - Validated component instances.
   * @param bindings - Validated output-to-input bindings.
   * @throws TimonelError for duplicate nodes, missing or incompatible endpoints,
   * repeated input bindings, unconnected required inputs or dependency cycles.
   * @remarks Kahn's iterative algorithm uses a FIFO queue seeded with sorted
   * root IDs. Consumers of each producer are visited in ascending ID order.
   * This is deterministic but not a globally lexicographically minimal order.
   */
  constructor(components: readonly Component[], bindings: readonly Binding[]) {
    const vertices = new Map<string, Vertex>();
    const charts = new Set<Component['resources']>();
    for (const component of snapshot(components, Component.is)) {
      if (
        vertices.has(component.id) ||
        (component.resources !== undefined && charts.has(component.resources))
      ) {
        throw new TimonelError('GRAPH_DUPLICATE_COMPONENT');
      }
      const ports = new Map(
        component.ports.map((port) => [port.direction + ':' + port.name, port]),
      );
      vertices.set(component.id, { component, ports, consumers: new Set(), degree: 0 });
      if (component.resources !== undefined) charts.add(component.resources);
    }

    const boundInputs = new Set<string>();
    for (const binding of snapshot(bindings, Binding.is)) {
      const producer = endpointVertex(binding.output, vertices);
      const consumer = endpointVertex(binding.input, vertices);
      const inputKey = consumer.component.id + ':' + binding.input.port.name;
      if (boundInputs.has(inputKey)) throw new TimonelError('PORT_INPUT_ALREADY_BOUND');
      boundInputs.add(inputKey);
      if (!producer.consumers.has(consumer.component.id)) {
        producer.consumers.add(consumer.component.id);
        consumer.degree++;
      }
    }

    const sorted = Array.from(vertices.values()).sort((a, b) =>
      a.component.id < b.component.id ? -1 : a.component.id > b.component.id ? 1 : 0,
    );
    const edges: DependencyEdge[] = [];
    const adjacency = new Map<Vertex, readonly Vertex[]>();
    const queue: Vertex[] = [];
    for (const vertex of sorted) {
      const id = vertex.component.id;
      for (const port of vertex.component.ports) {
        if (
          port.direction === 'input' &&
          port.presence === 'required' &&
          !boundInputs.has(id + ':' + port.name)
        )
          throw new TimonelError('PORT_REQUIRED_INPUT_MISSING');
      }
      const children: Vertex[] = [];
      for (const consumer of Array.from(vertex.consumers).sort()) {
        const child = vertices.get(consumer);
        if (!child) throw new TimonelError('GRAPH_ENDPOINT_UNKNOWN');
        children.push(child);
        edges.push(Object.freeze({ producer: id, consumer }));
      }
      adjacency.set(vertex, children);
      if (vertex.degree === 0) queue.push(vertex);
    }

    const order: Component[] = [];
    for (const vertex of queue) {
      order.push(vertex.component);
      const children = adjacency.get(vertex);
      if (!children) throw new TimonelError('OPERATION_FAILED');
      for (const child of children) {
        child.degree--;
        if (child.degree === 0) queue.push(child);
      }
    }
    if (order.length !== sorted.length) throw new TimonelError('GRAPH_CYCLE');
    this.nodes = Object.freeze(sorted.map((vertex) => vertex.component));
    this.edges = Object.freeze(edges);
    this.order = Object.freeze(order);
    Object.freeze(this);
  }
}

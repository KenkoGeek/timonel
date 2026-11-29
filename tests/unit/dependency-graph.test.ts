import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import {
  Binding,
  ChartDefinition,
  Component,
  DependencyGraph,
  PortContract,
  TimonelError,
  Voyage,
  type DiagnosticCode,
  type PortDirection,
} from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
function port<D extends PortDirection>(name: string, direction: D) {
  return new PortContract({
    name,
    direction,
    type: 'service.url',
    sensitivity: 'public',
    presence: 'optional',
  });
}
function component(id: string, ...ports: PortContract[]): Component {
  return new Component({ id, chart, ports });
}
function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}
function ids(nodes: readonly Component[]) {
  return nodes.map((node) => node.id);
}

test('orders a diamond and disconnected nodes independently of registration order', () => {
  const out = port('out', 'output');
  const left = port('left', 'input');
  const right = port('right', 'input');
  const a = component('a', out);
  const b = component('b', left, out);
  const c = component('c', left, out);
  const d = component('d', left, right);
  const z = component('z');
  const voyage = new Voyage('fleet');
  for (const item of [d, c, z, b, a]) voyage.add(item);
  voyage.connect(c.endpoint(out), d.endpoint(right));
  voyage.connect(a.endpoint(out), c.endpoint(left));
  voyage.connect(b.endpoint(out), d.endpoint(left));
  voyage.connect(a.endpoint(out), b.endpoint(left));
  const graph = new DependencyGraph(voyage.components, voyage.bindings);
  const reordered = new DependencyGraph(
    [...voyage.components].reverse(),
    [...voyage.bindings].reverse(),
  );
  assert.deepEqual(ids(graph.nodes), ['a', 'b', 'c', 'd', 'z']);
  assert.deepEqual(ids(graph.order), ['a', 'z', 'b', 'c', 'd']);
  assert.deepEqual(graph.edges, [
    { producer: 'a', consumer: 'b' },
    { producer: 'a', consumer: 'c' },
    { producer: 'b', consumer: 'd' },
    { producer: 'c', consumer: 'd' },
  ]);
  assert.deepEqual(reordered, graph);
  assert.ok(Object.isFrozen(graph) && Object.isFrozen(graph.nodes) && Object.isFrozen(graph.order));
  assert.ok(Object.isFrozen(graph.edges) && graph.edges.every(Object.isFrozen));
  voyage.add(component('late'));
  assert.equal(graph.nodes.length, 5);
});

test('deduplicates parallel component edges without accepting duplicate input bindings', () => {
  const out = port('out', 'output');
  const first = port('first', 'input');
  const second = port('second', 'input');
  const voyage = new Voyage('fleet');
  const a = voyage.add(component('a', out));
  const b = voyage.add(component('b', first, second));
  voyage.connect(a.endpoint(out), b.endpoint(first));
  voyage.connect(a.endpoint(out), b.endpoint(second));
  const graph = new DependencyGraph(voyage.components, voyage.bindings);
  assert.deepEqual(ids(graph.order), ['a', 'b']);
  assert.deepEqual(graph.edges, [{ producer: 'a', consumer: 'b' }]);
  const bindings = voyage.bindings;
  assert.throws(
    () => new DependencyGraph(voyage.components, [...bindings, ...bindings]),
    code('PORT_INPUT_ALREADY_BOUND'),
  );
});

test('rejects missing nodes, unknown ports and mismatched declared metadata', () => {
  const out = port('out', 'output');
  const input = port('in', 'input');
  const a = component('a', out);
  const b = component('b', input);
  const binding = Binding.create(
    { componentId: 'a', port: out },
    { componentId: 'b', port: input },
  );
  assert.throws(() => new DependencyGraph([a], [binding]), code('GRAPH_ENDPOINT_UNKNOWN'));
  assert.throws(() => new DependencyGraph([b], [binding]), code('GRAPH_ENDPOINT_UNKNOWN'));
  assert.throws(
    () => new DependencyGraph([component('a'), b], [binding]),
    code('GRAPH_ENDPOINT_UNKNOWN'),
  );
  const different = new PortContract({
    name: 'out',
    direction: 'output',
    type: 'service.url',
    sensitivity: 'secret',
    presence: 'optional',
  });
  assert.throws(
    () => new DependencyGraph([component('a', different), b], [binding]),
    code('GRAPH_ENDPOINT_CONTRACT_MISMATCH'),
  );
});

test('rejects self loops and cycles even when another disconnected node is valid', () => {
  const out = port('out', 'output');
  const input = port('in', 'input');
  const voyage = new Voyage('fleet');
  const a = voyage.add(component('a', out, input));
  const b = voyage.add(component('b', out, input));
  voyage.add(component('z'));
  voyage.connect(a.endpoint(out), b.endpoint(input));
  voyage.connect(b.endpoint(out), a.endpoint(input));
  assert.throws(() => new DependencyGraph(voyage.components, voyage.bindings), code('GRAPH_CYCLE'));
  const self = Binding.create({ componentId: 'a', port: out }, { componentId: 'a', port: input });
  assert.throws(() => new DependencyGraph([a], [self]), code('GRAPH_CYCLE'));
});

test('rejects duplicate identities, duplicate resource charts and unconnected required inputs', () => {
  const a = component('a');
  assert.throws(() => new DependencyGraph([a, a], []), code('GRAPH_DUPLICATE_COMPONENT'));
  const resources = new Chart(new App(), 'shared');
  const first = new Component({ id: 'first', chart, resources });
  const second = new Component({ id: 'second', chart, resources });
  assert.throws(() => new DependencyGraph([first, second], []), code('GRAPH_DUPLICATE_COMPONENT'));
  const required = new PortContract({
    name: 'required',
    direction: 'input',
    type: 'service.url',
    sensitivity: 'public',
    presence: 'required',
  });
  assert.throws(
    () => new DependencyGraph([component('a', required)], []),
    code('PORT_REQUIRED_INPUT_MISSING'),
  );
  assert.deepEqual(new DependencyGraph([], []).order, []);
});

test('rejects sparse arrays, proxies, accessors and forged entries without invoking them', () => {
  const a = component('a');
  const sparse = [a, a];
  delete sparse[0];
  assert.throws(() => new DependencyGraph(sparse, []), code('INVALID_INPUT'));
  let called = false;
  const array = [a];
  Object.defineProperty(array, '0', {
    enumerable: true,
    get() {
      called = true;
      return a;
    },
  });
  assert.throws(() => new DependencyGraph(array, []), code('INVALID_INPUT'));
  assert.equal(called, false);
  assert.throws(() => new DependencyGraph(new Proxy([a], {}), []), code('INVALID_INPUT'));
  const revoked = Proxy.revocable([a], {});
  revoked.revoke();
  assert.throws(() => new DependencyGraph(revoked.proxy, []), code('INVALID_INPUT'));
  assert.throws(
    () => Reflect.construct(DependencyGraph, [[{ id: 'a' }], []]),
    code('INVALID_INPUT'),
  );
  assert.throws(() => Reflect.construct(DependencyGraph, [[a], [{}]]), code('INVALID_INPUT'));
});

test('orders a deep chain without recursive graph traversal', () => {
  const out = port('out', 'output');
  const input = port('in', 'input');
  const voyage = new Voyage('fleet');
  let previous: Component | undefined;
  for (let i = 0; i < 2000; i++) {
    const next = voyage.add(component('node-' + String(i).padStart(4, '0'), out, input));
    if (previous) voyage.connect(previous.endpoint(out), next.endpoint(input));
    previous = next;
  }
  const graph = new DependencyGraph(
    [...voyage.components].reverse(),
    [...voyage.bindings].reverse(),
  );
  assert.deepEqual(graph.order, voyage.components);
  assert.equal(graph.edges.length, 1999);
});

test('orders components across independent construct trees without mutating them', () => {
  const appA = new App();
  const appB = new App();
  const resourcesA = new Chart(appA, 'shared');
  const resourcesB = new Chart(appB, 'shared');
  const out = port('out', 'output');
  const input = port('in', 'input');
  const voyage = new Voyage('fleet');
  const consumer = voyage.add(
    new Component({ id: 'consumer', chart, resources: resourcesB, ports: [input] }),
  );
  const producer = voyage.add(
    new Component({ id: 'producer', chart, resources: resourcesA, ports: [out] }),
  );
  const beforeA = appA.node.findAll();
  const beforeB = appB.node.findAll();
  voyage.connect(producer.endpoint(out), consumer.endpoint(input));
  const graph = new DependencyGraph(voyage.components, voyage.bindings);
  assert.deepEqual(graph.order, [producer, consumer]);
  assert.deepEqual(appA.node.findAll(), beforeA);
  assert.deepEqual(appB.node.findAll(), beforeB);
  assert.equal(resourcesA.node.scope, appA);
  assert.equal(resourcesB.node.scope, appB);
});

import {
  Binding,
  ChartDefinition,
  Component,
  DependencyGraph,
  PortContract,
  Voyage,
  type DependencyEdge,
} from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
const output = new PortContract({
  name: 'url',
  direction: 'output',
  type: 'service.url',
  sensitivity: 'public',
  presence: 'required',
});
const input = new PortContract({
  name: 'url',
  direction: 'input',
  type: 'service.url',
  sensitivity: 'public',
  presence: 'required',
});
const voyage = new Voyage('fleet');
const api = voyage.add(new Component({ id: 'api', chart, ports: [output] }));
const worker = voyage.add(new Component({ id: 'worker', chart, ports: [input] }));
const binding: Binding = voyage.connect(api.endpoint(output), worker.endpoint(input));
const graph = new DependencyGraph(voyage.components, [binding]);
const order: readonly Component[] = graph.order;
const edges: readonly DependencyEdge[] = graph.edges;
void order;
void edges;
// @ts-expect-error Component identity requires a validated Component.
new DependencyGraph([{ id: 'api' }], []);
// @ts-expect-error Binding must be an authenticated Binding.
new DependencyGraph([api], [{ output: binding.output, input: binding.input }]);
// @ts-expect-error Ordering is immutable.
graph.order.push(api);
// @ts-expect-error Edges are immutable.
graph.edges.push({ producer: 'api', consumer: 'worker' });

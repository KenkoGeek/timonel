import {
  Binding,
  ChartDefinition,
  Component,
  DependencyGraph,
  PortContract,
  SupplementalContract,
  applySupplementalContracts,
  ValueSchema,
  type ImportedChart,
} from 'timonel';
declare const chart: ImportedChart;
const supplement = SupplementalContract.read('', new TextEncoder().encode('{"type":"string"}'));
const view = chart.withContracts([supplement]);
const schema: ValueSchema = applySupplementalContracts(ValueSchema.read(), [supplement]);
void [view, schema];
// @ts-expect-error unadmitted contract
chart.withContracts([{ pointer: '', schema }]);
// @ts-expect-error schema must be admitted bytes
SupplementalContract.read('', { type: 'string' });
// @ts-expect-error immutable target
supplement.pointer = '/other';

const definition = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'fleet', version: '1.0.0' },
});
const out = new PortContract({
  name: 'credential',
  type: 'service.url',
  direction: 'output',
  sensitivity: 'secret',
  presence: 'required',
});
const input = new PortContract({
  name: 'credential',
  type: 'service.url',
  direction: 'input',
  sensitivity: 'secret',
  presence: 'required',
});
const publicInput = new PortContract({
  name: 'public-credential',
  type: 'service.url',
  direction: 'input',
  sensitivity: 'public',
  presence: 'required',
});
const producer = new Component({ id: 'producer', chart: definition, ports: [out] });
const consumer = new Component({ id: 'consumer', chart: definition, ports: [input, publicInput] });
const binding = Binding.create(
  { componentId: producer.id, port: out },
  { componentId: consumer.id, port: input },
);
const graph = new DependencyGraph([producer, consumer], [binding]);
void graph;
Binding.create(
  { componentId: producer.id, port: out },
  // @ts-expect-error Secret contracts cannot be downgraded to a public input.
  { componentId: consumer.id, port: publicInput },
);
// @ts-expect-error An input cannot be used as the producer.
Binding.create({ componentId: consumer.id, port: input }, { componentId: producer.id, port: out });
// @ts-expect-error Untyped graph nodes are not validated components.
new DependencyGraph([{ id: 'producer' }], [binding]);
// @ts-expect-error The graph only accepts authenticated bindings.
new DependencyGraph([producer, consumer], [{ output: binding.output, input: binding.input }]);

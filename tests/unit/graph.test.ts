import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Binding,
  ChartDefinition,
  Component,
  DependencyGraph,
  PortContract,
  TimonelError,
  Voyage,
  type DiagnosticCode,
} from 'timonel';

function hasCode(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}

test('US2 graph accepts a complete protected binding and rejects incomplete or forged graphs', () => {
  const chart = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
  });
  const output = new PortContract({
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
    name: 'credential',
    type: 'service.url',
    direction: 'input',
    sensitivity: 'public',
    presence: 'required',
  });
  const voyage = new Voyage('fleet');
  const producer = voyage.add(new Component({ id: 'producer', chart, ports: [output] }));
  const consumer = voyage.add(new Component({ id: 'consumer', chart, ports: [input] }));
  assert.throws(
    () => new DependencyGraph(voyage.components, []),
    hasCode('PORT_REQUIRED_INPUT_MISSING'),
  );
  assert.throws(
    () =>
      Reflect.apply(Binding.create, Binding, [
        { componentId: producer.id, port: output },
        { componentId: 'consumer', port: publicInput },
      ]),
    hasCode('PORT_SENSITIVITY_MISMATCH'),
  );
  const binding = voyage.connect(producer.endpoint(output), consumer.endpoint(input));
  voyage.validateBindings();
  const graph = new DependencyGraph(voyage.components, voyage.bindings);
  assert.deepEqual(graph.order, [producer, consumer]);
  assert.deepEqual(graph, new DependencyGraph([...voyage.components].reverse(), [binding]));
  assert.throws(
    () => new DependencyGraph([producer], [binding]),
    hasCode('GRAPH_ENDPOINT_UNKNOWN'),
  );
  assert.throws(
    () => new DependencyGraph([producer, producer, consumer], [binding]),
    hasCode('GRAPH_DUPLICATE_COMPONENT'),
  );
  assert.throws(
    () => new DependencyGraph(voyage.components, [binding, binding]),
    hasCode('PORT_INPUT_ALREADY_BOUND'),
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Binding,
  ChartDefinition,
  Component,
  PortContract,
  TimonelError,
  Voyage,
  type DiagnosticCode,
  type PortDirection,
  type PortPresence,
  type PortSensitivity,
} from 'timonel';

function port<
  T extends string,
  D extends PortDirection,
  S extends PortSensitivity,
  P extends PortPresence,
>(name: string, type: T, direction: D, sensitivity: S, presence: P): PortContract<T, D, S, P> {
  return new PortContract({ name, type, direction, sensitivity, presence });
}

function component(id: string, ...ports: PortContract[]): Component {
  return new Component({
    id,
    ports,
    chart: new ChartDefinition({ kind: 'application', metadata: { name: id, version: '1.0.0' } }),
  });
}

function code(expected: DiagnosticCode) {
  return (error: unknown): boolean =>
    error instanceof TimonelError && error.diagnostic.code === expected;
}

test('registers compatible endpoints, snapshots metadata and permits output fan-out', () => {
  const output = port('endpoint', 'service.url', 'output', 'public', 'required');
  const input = port('endpoint', 'service.url', 'input', 'public', 'required');
  const protectedInput = port('endpoint', 'service.url', 'input', 'secret', 'required');
  const voyage = new Voyage('fleet');
  const producer = voyage.add(component('api', output));
  const consumer = voyage.add(component('worker', input));
  const protectedConsumer = voyage.add(component('scheduler', protectedInput));
  assert.throws(() => voyage.validateBindings(), code('PORT_REQUIRED_INPUT_MISSING'));
  const binding = voyage.connect(producer.endpoint(output), consumer.endpoint(input));
  const snapshot = voyage.bindings;
  voyage.connect(producer.endpoint(output), protectedConsumer.endpoint(protectedInput));
  assert.doesNotThrow(() => voyage.validateBindings());
  assert.equal(snapshot.length, 1);
  assert.equal(voyage.bindings.length, 2);
  assert.ok(Binding.is(binding) && Object.isFrozen(binding) && Object.isFrozen(binding.output));
  assert.equal(binding.output.componentId, 'api');
  assert.equal(binding.input.componentId, 'worker');
  assert.equal(binding.output.port.type, 'service.url');
  assert.notEqual(binding.output.port, output);
  assert.doesNotMatch(JSON.stringify(binding), /metadata|resources|chart|payload/);
  assert.throws(
    () => voyage.connect(producer.endpoint(output), consumer.endpoint(input)),
    code('PORT_INPUT_ALREADY_BOUND'),
  );
  assert.equal(voyage.bindings.length, 2);
});

test('rejects incompatible types, directions, secret downgrade and unavailable required inputs', () => {
  const voyage = new Voyage('fleet');
  const output = port('endpoint', 'service.url', 'output', 'secret', 'optional');
  const wrongType = port('wrong-type', 'database.url', 'input', 'secret', 'optional');
  const publicInput = port('public', 'service.url', 'input', 'public', 'optional');
  const required = port('required', 'service.url', 'input', 'secret', 'required');
  const optional = port('optional', 'service.url', 'input', 'secret', 'optional');
  const producer = voyage.add(component('api', output));
  const consumer = voyage.add(component('worker', wrongType, publicInput, required, optional));
  const source = producer.endpoint(output);
  for (const [input, expected] of [
    [wrongType, 'PORT_TYPE_MISMATCH'],
    [publicInput, 'PORT_SENSITIVITY_MISMATCH'],
    [required, 'PORT_PRESENCE_MISMATCH'],
  ] as const) {
    assert.throws(
      () => Reflect.apply(voyage.connect, voyage, [source, consumer.endpoint(input)]),
      code(expected),
    );
    assert.equal(voyage.bindings.length, 0);
  }
  assert.throws(
    () => Reflect.apply(voyage.connect, voyage, [consumer.endpoint(optional), source]),
    code('PORT_DIRECTION_MISMATCH'),
  );
  voyage.connect(source, consumer.endpoint(optional));
  assert.throws(() => voyage.validateBindings(), code('PORT_REQUIRED_INPUT_MISSING'));
  assert.equal(voyage.bindings.length, 1);
});

test('requires the exact declared ports and registered component instances', () => {
  const out = port('endpoint', 'service.url', 'output', 'public', 'required');
  const input = port('endpoint', 'service.url', 'input', 'public', 'required');
  const other = port('endpoint', 'service.url', 'output', 'public', 'required');
  const voyage = new Voyage('fleet');
  const producer = voyage.add(component('api', out));
  const target = voyage.add(component('worker', input));
  const foreign = component('api', out);
  assert.throws(() => producer.endpoint(other), code('PORT_ENDPOINT_UNKNOWN'));
  assert.throws(
    () => voyage.connect(foreign.endpoint(out), target.endpoint(input)),
    code('PORT_ENDPOINT_UNKNOWN'),
  );
  assert.throws(
    () => voyage.connect({ component: producer, port: other }, target.endpoint(input)),
    code('PORT_ENDPOINT_UNKNOWN'),
  );
  assert.equal(voyage.bindings.length, 0);
});

test('declared port arrays are frozen snapshots, and duplicate names per direction are rejected', () => {
  const output = port('endpoint', 'service.url', 'output', 'public', 'required');
  const duplicate = port('endpoint', 'database.url', 'output', 'secret', 'optional');
  const input = port('endpoint', 'service.url', 'input', 'public', 'optional');
  assert.throws(() => component('api', output, duplicate), code('PORT_DUPLICATE'));
  const ports = [output, input];
  const node = new Component({ id: 'api', chart: component('other').chart, ports });
  ports.pop();
  assert.deepEqual(node.ports, [output, input]);
  assert.ok(Object.isFrozen(node.ports));
  const voyage = new Voyage('fleet');
  voyage.add(node);
  assert.doesNotThrow(() => voyage.validateBindings());
});

test('rejects malformed port metadata and accessors without executing them', () => {
  const valid = {
    name: 'endpoint',
    type: 'service.url',
    direction: 'output',
    sensitivity: 'public',
    presence: 'required',
  };
  for (const change of [
    { name: '../x' },
    { type: '' },
    { direction: 'both' },
    { sensitivity: 'unknown' },
    { presence: 'always' },
    { payload: 'private-data' },
  ]) {
    assert.throws(
      () => Reflect.construct(PortContract, [{ ...valid, ...change }]),
      code('INVALID_INPUT'),
    );
  }
  let called = false;
  const accessor = {
    ...valid,
    get name() {
      called = true;
      return 'endpoint';
    },
  };
  assert.throws(() => Reflect.construct(PortContract, [accessor]), code('INVALID_INPUT'));
  assert.equal(called, false);
  const voyage = new Voyage('fleet');
  const output = port('endpoint', 'service.url', 'output', 'public', 'required');
  const input = port('endpoint', 'service.url', 'input', 'public', 'required');
  const producer = voyage.add(component('api', output));
  const target = voyage.add(component('worker', input));
  assert.throws(
    () =>
      voyage.connect(
        {
          get component() {
            called = true;
            return producer;
          },
          port: output,
        },
        target.endpoint(input),
      ),
    code('INVALID_INPUT'),
  );
  assert.equal(called, false);
  assert.equal(voyage.bindings.length, 0);
});

test('validates standalone binding metadata without retaining payload-bearing objects', () => {
  const output = port('endpoint', 'service.url', 'output', 'secret', 'required');
  const input = port('endpoint', 'service.url', 'input', 'secret', 'required');
  const binding = Binding.create(
    { componentId: 'api', port: output },
    { componentId: 'worker', port: input },
  );
  assert.ok(Binding.is(binding));
  assert.equal(binding.input.port.sensitivity, 'secret');
  assert.equal(Binding.is({ output: binding.output, input: binding.input }), false);
  assert.throws(
    () =>
      Binding.create(
        { componentId: '../api', port: output },
        { componentId: 'worker', port: input },
      ),
    code('INVALID_INPUT'),
  );
  assert.throws(
    () => Reflect.construct(Binding, [Symbol(), binding.output, binding.input]),
    code('INVALID_INPUT'),
  );
});

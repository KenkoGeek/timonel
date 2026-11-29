import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Chart, ApiObject } from 'cdk8s';
import { Construct } from 'constructs';
import { Voyage, Component, ChartDefinition, TimonelError } from 'timonel';

function definition(name = 'worker'): ChartDefinition {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name, version: '1.0.0' },
    values: { enabled: false },
  });
}

test('groups actual native components in stable registration order', () => {
  const voyage = new Voyage('fleet');
  const first = new Component({ id: 'worker', chart: definition() });
  const second = new Component({ id: 'api', chart: definition('api') });
  assert.equal(voyage.name, 'fleet');
  assert.equal(voyage.add(first), first);
  const snapshot = voyage.components;
  assert.equal(voyage.add(second), second);
  assert.deepEqual(snapshot, [first]);
  assert.deepEqual(voyage.components, [first, second]);
  assert.equal(voyage.get('api'), second);
  assert.equal(voyage.get('absent'), undefined);
  assert.ok(Object.isFrozen(first) && Object.isFrozen(voyage) && Object.isFrozen(snapshot));
  assert.equal(first.chart.values.enabled, false);
});

test('rejects duplicate identity atomically without prohibiting reuse of metadata', () => {
  const chart = definition();
  const voyage = new Voyage('fleet');
  const first = voyage.add(new Component({ id: 'first', chart }));
  const second = new Component({ id: 'second', chart });
  assert.throws(
    () => voyage.add(new Component({ id: 'first', chart: definition('other') })),
    TimonelError,
  );
  assert.throws(() => voyage.add(first), TimonelError);
  assert.deepEqual(voyage.components, [first]);
  voyage.add(second);
  assert.deepEqual(voyage.components, [first, second]);
});

test('preserves caller-owned app, nested construct scopes, dependencies and resources', () => {
  const app = new App();
  const scope = new Construct(app, 'scope');
  const chart = new Chart(scope, 'worker', { namespace: 'fleet' });
  const group = new Construct(chart, 'group');
  const config = new ApiObject(group, 'config', {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    data: { enabled: 'false' },
  });
  const account = new ApiObject(chart, 'account', { apiVersion: 'v1', kind: 'ServiceAccount' });
  account.node.addDependency(config);
  const sibling = new Chart(scope, 'sibling');
  const nested = new Chart(chart, 'nested');
  const beforeNodes = app.node.findAll();
  const before = chart.toJson();
  const voyage = new Voyage('fleet');
  const worker = voyage.add(new Component({ id: 'worker', chart: definition(), resources: chart }));
  voyage.add(new Component({ id: 'nested', chart: definition('nested'), resources: nested }));
  assert.equal(worker.resources, chart);
  assert.equal(chart.node.scope, scope);
  assert.equal(config.node.scope, group);
  assert.equal(sibling.node.scope, scope);
  assert.equal(App.of(chart), app);
  assert.deepEqual(app.node.findAll(), beforeNodes);
  assert.deepEqual(chart.toJson(), before);
  assert.equal(before.length, 2);
  assert.throws(
    () => voyage.add(new Component({ id: 'again', chart: definition(), resources: chart })),
    TimonelError,
  );
  assert.equal(voyage.components.length, 2);
});

test('rejects invalid identities and unvalidated structural lookalikes', () => {
  const chart = definition();
  for (const id of [
    '',
    'Uppercase',
    '../escape',
    'a/b',
    'a--b',
    '-a',
    'a-',
    'a\n',
    'a'.repeat(64),
  ]) {
    assert.throws(() => new Voyage(id), TimonelError);
    assert.throws(() => new Component({ id, chart }), TimonelError);
  }
  const voyage = new Voyage('fleet');
  assert.throws(() => Reflect.apply(voyage.add, voyage, [{ id: 'worker', chart }]), TimonelError);
  assert.throws(() => Reflect.construct(Component, [{ id: 'worker', chart: {} }]), TimonelError);
  const app = new App();
  assert.throws(
    () =>
      Reflect.construct(Component, [
        { id: 'worker', chart, resources: new Construct(app, 'group') },
      ]),
    TimonelError,
  );
  assert.equal(voyage.components.length, 0);
});

test('rejects accessors and unknown options without running user code', () => {
  let called = false;
  const chart = definition();
  const options = {
    get id() {
      called = true;
      return 'worker';
    },
    chart,
  };
  assert.throws(() => new Component(options), TimonelError);
  assert.equal(called, false);
  assert.throws(
    () => Reflect.construct(Component, [{ id: 'worker', chart, manifest: 'raw' }]),
    TimonelError,
  );
});

test('library definitions cannot attach a resource-emitting chart', () => {
  const chart = new ChartDefinition({
    kind: 'library',
    metadata: { name: 'helpers', version: '1.0.0' },
  });
  const app = new App();
  const resources = new Chart(app, 'resources');
  assert.throws(() => new Component({ id: 'helpers', chart, resources }), TimonelError);
  assert.equal(new Component({ id: 'helpers', chart }).resources, undefined);
});

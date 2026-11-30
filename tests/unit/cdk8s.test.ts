import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { compileCdk8sChart, TimonelError } from 'timonel';
import { cdk8sFixture } from '../fixtures/native/cdk8s-chart.ts';

test('uses the existing tree without adding or moving resources', async () => {
  const fixture = cdk8sFixture();
  const before = fixture.app.node.findAll().map((node) => node.node.path);
  const files = await compileCdk8sChart(fixture.chart);
  assert.equal(files.length, 1);
  assert.equal(files[0]?.path, 'templates/resources.yaml');
  assert.deepEqual(await compileCdk8sChart(fixture.chart), files);
  assert.deepEqual(
    fixture.app.node.findAll().map((node) => node.node.path),
    before,
  );
  assert.equal(fixture.deployment.node.scope, fixture.workload);
  assert.equal(fixture.chart.node.scope, fixture.group);
  assert.ok(Object.isFrozen(files));
  assert.ok(Object.isFrozen(files[0]));
  assert.equal(fixture.chart.toJson().length, 4);
  assert.equal(fixture.sibling.toJson().length, 1);
  assert.equal(fixture.nested.toJson().length, 1);
});

test('empty charts emit no hidden resources and invalid scopes fail', async () => {
  const app = new App();
  const chart = new Chart(app, 'empty');
  assert.deepEqual(await compileCdk8sChart(chart), []);
  const detached = new Chart(Reflect.construct(Construct, [undefined, 'detached']), 'chart');
  for (const value of [app, detached, {}, [], 'raw']) {
    await assert.rejects(() => Reflect.apply(compileCdk8sChart, undefined, [value]), TimonelError);
  }
});

test('compatibility workloads create only explicitly requested resources', async () => {
  const { createWorkload, createWorkloadService } =
    await import('../../dist/integrations/cdk8s/compat/index.js');
  const app = new App();
  const chart = new Chart(app, 'chart');
  const selector = { app: 'worker' };
  const containers = [{ name: 'worker', image: 'nginx:1.28' }];
  for (const replicas of [-1, 1.5, Number.NaN]) {
    assert.throws(
      () => createWorkload(chart, 'bad', { selector, containers, replicas }),
      TimonelError,
    );
  }
  assert.throws(() => createWorkload(chart, 'bad', { selector: {}, containers }), TimonelError);
  assert.throws(() => createWorkload(chart, 'bad', { selector, containers: [] }), TimonelError);
  assert.throws(() => createWorkloadService(chart, 'bad', { selector, ports: [] }), TimonelError);
  assert.equal(chart.toJson().length, 0);
  const worker = createWorkload(chart, 'worker', { selector, containers, replicas: 0 });
  assert.equal(worker.node.scope, chart);
  assert.equal(chart.toJson().length, 1);
  const service = createWorkloadService(chart, 'service', { selector, ports: [{ port: 80 }] });
  assert.equal(service.node.scope, chart);
  assert.equal(chart.toJson().length, 2);
  const workload: unknown = worker.toJson();
  assert.ok(workload && typeof workload === 'object' && 'spec' in workload);
  assert.deepEqual(workload.spec, {
    replicas: 0,
    selector: { matchLabels: selector },
    template: { metadata: { labels: selector }, spec: { containers } },
  });
  const endpoint: unknown = service.toJson();
  assert.ok(endpoint && typeof endpoint === 'object' && 'spec' in endpoint);
  assert.deepEqual(endpoint.spec, { selector, ports: [{ port: 80 }] });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiObject, App, Chart } from 'cdk8s';
import { KubeConfigMap, KubeJob } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  compileChartDefinitions,
  compileCdk8sChart,
  StaticCrd,
  registerHook,
  registerHelmTest,
  TimonelError,
  type HookOptions,
} from 'timonel';
import { crdOptions, lifecycleFixture } from '../fixtures/native/lifecycle.ts';

const rejects = (fn: () => unknown) => assert.throws(fn, TimonelError);
function resources() {
  const chart = new Chart(new App(), 'fixture');
  return {
    chart,
    job: new KubeJob(chart, 'job', {
      metadata: { name: 'job' },
      spec: {
        template: {
          spec: { restartPolicy: 'Never', containers: [{ name: 'check', image: 'busybox:1.37' }] },
        },
      },
    }),
  };
}
test('validates hook events, weights and policies without invoking getters', () => {
  const { job } = resources();
  for (const options of [
    { events: [] },
    { events: ['pre-install', 'pre-install'] },
    { events: ['crd-install'] },
    { events: ['test-success'] },
    { events: ['PRE-INSTALL'] },
    { events: ['pre-install'], weight: 1.2 },
    { events: ['pre-install'], weight: 2147483648 },
    { events: ['pre-install'], weight: -2147483649 },
    { events: ['pre-install'], deletePolicies: [] },
    { events: ['pre-install'], deletePolicies: ['unknown'] },
    { events: ['pre-install'], outputLogPolicies: ['before-hook-creation'] },
    { events: ['pre-install'], unknown: true },
  ])
    rejects(() => Reflect.apply(registerHook, undefined, [job, options]));
  let accessed = false;
  rejects(() =>
    registerHook(job, {
      get events() {
        accessed = true;
        return ['pre-install'] as const;
      },
    }),
  );
  rejects(() =>
    registerHook(
      job,
      new Proxy({ events: ['pre-install'] } as HookOptions, {
        ownKeys() {
          accessed = true;
          return [];
        },
      }),
    ),
  );
  assert.equal(accessed, false);
  const options: {
    events: ['pre-install'];
    weight: number;
    deletePolicies: ['before-hook-creation'];
  } = {
    events: ['pre-install'],
    weight: -1,
    deletePolicies: ['before-hook-creation'],
  };
  registerHook(job, options);
  options.weight = 500;
  rejects(() => registerHook(job, { events: ['post-install'] }));
  rejects(() => registerHelmTest(job));
});

test('rejects raw annotations, non-workload test and log hooks, and generic resources', async () => {
  const { chart } = resources();
  const config = new KubeConfigMap(chart, 'config', { data: { key: 'value' } });
  rejects(() => registerHook(config, { events: ['test'] }));
  rejects(() =>
    registerHook(config, { events: ['pre-install'], outputLogPolicies: ['hook-failed'] }),
  );
  rejects(() => Reflect.apply(registerHelmTest, undefined, [config, {}]));
  const { job } = resources();
  rejects(() => Reflect.apply(registerHelmTest, undefined, [job, { events: ['post-install'] }]));
  new KubeConfigMap(chart, 'raw', { metadata: { annotations: { 'helm.sh/hook': 'pre-install' } } });
  await assert.rejects(compileCdk8sChart(chart), TimonelError);
  const forged = new Chart(new App(), 'generic');
  const generic = new ApiObject(forged, 'fake', { apiVersion: 'batch/v1', kind: 'Job' });
  registerHook(generic, { events: ['pre-install'] });
  await assert.rejects(compileCdk8sChart(forged), TimonelError);
});

test('hook registrations are deterministic and do not modify authored resources', async () => {
  const fixture = lifecycleFixture();
  const original = fixture.resources.toJson();
  const files = await compileCdk8sChart(fixture.resources);
  assert.deepEqual(await compileCdk8sChart(fixture.resources), files);
  assert.deepEqual(fixture.resources.toJson(), original);
  assert.ok(files[0]?.content.includes('pre-install,pre-upgrade,pre-delete,pre-rollback'));
  assert.ok(files[0]?.content.includes('helm.sh/hook-output-log-policy'));
});

test('rejects invalid CRD identity, versions, structural schema and injected raw fields', () => {
  const version = crdOptions.versions[0];
  for (const options of [
    { ...crdOptions, group: '../invalid' },
    { ...crdOptions, group: 'reserved.k8s.io' },
    { ...crdOptions, scope: 'NamespacedOrCluster' },
    { ...crdOptions, versions: [] },
    { ...crdOptions, versions: [{ ...version, storage: false }] },
    { ...crdOptions, versions: [{ ...version, served: false }] },
    { ...crdOptions, versions: [version, version] },
    { ...crdOptions, versions: [version, { ...version, name: 'v2' }] },
    { ...crdOptions, versions: [{ ...version, schema: { type: 'string' } }] },
    {
      ...crdOptions,
      versions: [{ ...version, schema: { type: 'object', properties: {}, required: ['missing'] } }],
    },
    {
      ...crdOptions,
      versions: [{ ...version, schema: { type: 'object', properties: { x: { type: 'array' } } } }],
    },
    {
      ...crdOptions,
      versions: [
        {
          ...version,
          schema: {
            type: 'object',
            properties: { x: { type: 'integer', minimum: 5, maximum: 1 } },
          },
        },
      ],
    },
    {
      ...crdOptions,
      versions: [
        { ...version, schema: { type: 'object', properties: {}, additionalProperties: true } },
      ],
    },
    {
      ...crdOptions,
      versions: [
        {
          ...version,
          schema: { type: 'object', properties: { x: { $ref: 'https://example.invalid' } } },
        },
      ],
    },
    { ...crdOptions, conversion: { strategy: 'Webhook' } },
    { ...crdOptions, versions: [{ ...version, schema: { type: 'object', properties: {} } }] },
  ])
    rejects(() => Reflect.construct(StaticCrd, [options]));
  let accessed = false;
  rejects(
    () =>
      new StaticCrd({
        ...crdOptions,
        get group() {
          accessed = true;
          return 'example.invalid';
        },
      }),
  );
  assert.equal(accessed, false);
  const loop: Record<string, unknown> = { type: 'array' };
  loop.items = loop;
  rejects(() =>
    Reflect.construct(StaticCrd, [
      {
        ...crdOptions,
        versions: [{ ...version, schema: { type: 'object', properties: { loop } } }],
      },
    ]),
  );
});

test('static CRD packaging is branded, deterministic and rejects duplicate native definitions', () => {
  const crd = new StaticCrd(crdOptions);
  const make = (name: string, kind: 'application' | 'library' = 'application') =>
    new ChartDefinition({
      kind,
      metadata: { name, version: '1.0.0' },
      packaging: { crds: [crd] },
    });
  const files = compileChartDefinitions(make('fixture'));
  const file = files.find((file) => file.path === 'crds/voyages.fixtures.timonel.example.yaml');
  assert.ok(file);
  const value = JSON.parse(file.content);
  assert.equal(value.kind, 'CustomResourceDefinition');
  assert.equal(
    value.spec.versions[0].schema.openAPIV3Schema.properties.spec.properties.message.description,
    '{{ fail "static CRD text" }}',
  );
  assert.deepEqual(compileChartDefinitions(make('fixture')), files);
  rejects(() => make('library', 'library'));
  rejects(
    () =>
      new ChartDefinition({
        kind: 'application',
        metadata: { name: 'duplicate', version: '1.0.0' },
        packaging: { crds: [crd, crd] },
      }),
  );
  rejects(() =>
    Reflect.construct(ChartDefinition, [
      {
        kind: 'application',
        metadata: { name: 'forged', version: '1.0.0' },
        packaging: { crds: [{ name: crd.name, content: file.content }] },
      },
    ]),
  );
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'root', version: '1.0.0' },
    dependencies: [{ chart: make('first') }, { chart: make('second') }],
  });
  rejects(() => compileChartDefinitions(root));
});

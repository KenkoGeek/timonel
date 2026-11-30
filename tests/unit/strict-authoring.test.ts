import assert from 'node:assert/strict';
import test from 'node:test';
import { Widget, widgetOptions } from '../fixtures/native/custom-widget.ts';
import { ApiObject, App, Chart, JsonPatch } from 'cdk8s';
import { KubeConfigMap } from '../../dist/integrations/cdk8s/compat/index.js';
import {
  KubeControllerRevision,
  KubeDeviceClass,
  KubeResourceClaim,
  KubeResourceClaimTemplate,
  KubeStorageVersionV1Alpha1,
  KubeCustomResourceDefinition,
} from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  bindConfigMapData,
  defineCustomResource,
  ValueSchema,
  Expression,
  Template,
  TimonelError,
  literal,
  serializeTemplates,
  compileCdk8sChart,
} from 'timonel';

test('compiler ignores replaced public AST getters and brand predicates', () => {
  const expression = literal('safe');
  const fragment = Template.emit(expression);
  const expected = serializeTemplates([fragment]);
  const targets = [Expression, Template];
  const restore = targets.map((target) => ({
    target,
    ast: Object.getOwnPropertyDescriptor(target.prototype, 'ast'),
    is: Object.getOwnPropertyDescriptor(target, 'is'),
  }));
  try {
    for (const target of targets) {
      Object.defineProperty(target.prototype, 'ast', {
        get() {
          throw new Error('untrusted getter');
        },
      });
      Object.defineProperty(target, 'is', { value: () => true });
    }
    assert.equal(serializeTemplates([Template.emit(expression)]), expected);
    assert.equal(serializeTemplates([fragment]), expected);
    assert.throws(() => Reflect.apply(Template.emit, Template, [{}]), TimonelError);
    assert.throws(() => Reflect.apply(serializeTemplates, undefined, [[{}]]), TimonelError);
    assert.doesNotThrow(() => Template.when(literal(true), [fragment]));
  } finally {
    for (const { target, ast, is } of restore) {
      assert.ok(ast && is);
      Object.defineProperty(target.prototype, 'ast', ast);
      Object.defineProperty(target, 'is', is);
    }
  }
});

test('raw strings and manifest records are rejected at native boundaries', async () => {
  for (const value of ['{{ lookup }}', { kind: 'ConfigMap' }, null]) {
    assert.throws(() => Reflect.apply(Template.emit, Template, [value]), TimonelError);
    assert.throws(() => Reflect.apply(serializeTemplates, undefined, [[value]]), TimonelError);
    await assert.rejects(() => Reflect.apply(compileCdk8sChart, undefined, [value]), TimonelError);
  }
});

test('upstream chart synthesis ignores injected chart-level manifests', async () => {
  let calls = 0;
  class InjectingChart extends Chart {
    override toJson(): unknown[] {
      calls++;
      return [{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'injected' } }];
    }
  }
  const chart = new InjectingChart(new App(), 'audit');
  assert.deepEqual(await compileCdk8sChart(chart), []);
  new KubeConfigMap(chart, 'legitimate', { metadata: { name: 'legitimate' } });
  const files = await compileCdk8sChart(chart);
  assert.equal(files.length, 1);
  assert.match(files[0]?.content ?? '', /legitimate/);
  assert.doesNotMatch(files[0]?.content ?? '', /injected/);
  assert.equal(calls, 0);
});

test('rejects generic resources, resource overrides and untyped patches', async () => {
  const generic = new Chart(new App(), 'generic');
  new ApiObject(generic, 'raw', { apiVersion: 'v1', kind: 'ConfigMap', data: { raw: 'value' } });
  await assert.rejects(() => compileCdk8sChart(generic), TimonelError);
  const overridden = new Chart(new App(), 'override');
  const resource = new KubeConfigMap(overridden, 'config');
  Object.defineProperty(resource, 'toJson', {
    value: () => ({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'injected' } }),
  });
  await assert.rejects(() => compileCdk8sChart(overridden), TimonelError);
  const patched = new Chart(new App(), 'patch');
  new KubeConfigMap(patched, 'config').addJsonPatch(JsonPatch.add('/data', { raw: 'value' }));
  await assert.rejects(() => compileCdk8sChart(patched), TimonelError);
});

test('admits explicitly registered typed CRDs and validates complete synthesized data', async () => {
  const create = defineCustomResource(Widget, widgetOptions);
  const chart = new Chart(new App(), 'custom');
  create(chart, 'widget', { replicas: 2, message: '{{ fail "data" }}' });
  const files = await compileCdk8sChart(chart);
  assert.equal(files.length, 1);
  assert.match(files[0]?.content ?? '', /Widget/);
  assert.match(files[0]?.content ?? '', /replicas/);
});

test('rejects unregistered CRDs, incomplete schemas and invalid synthesized specs', async () => {
  const chart = new Chart(new App(), 'unregistered');
  new Widget(chart, 'widget', { replicas: 1, message: 'data' });
  await assert.rejects(compileCdk8sChart(chart), TimonelError);
  assert.throws(
    () => defineCustomResource(Widget, { ...widgetOptions, schema: ValueSchema.read() }),
    TimonelError,
  );
  assert.throws(
    () => Reflect.apply(defineCustomResource, undefined, [ApiObject, widgetOptions]),
    TimonelError,
  );
  const create = defineCustomResource(Widget, widgetOptions);
  for (const props of [
    { replicas: -1, message: 'data' },
    { replicas: '1', message: 'data' },
    { replicas: 1, message: 'data', extra: true },
  ]) {
    const invalid = new Chart(new App(), 'invalid');
    Reflect.apply(create, undefined, [invalid, 'widget', props]);
    await assert.rejects(compileCdk8sChart(invalid), TimonelError);
  }
});

test('rejects duplicate or mismatched synthesized identities and overridden base serializers', async () => {
  const duplicate = new Chart(new App(), 'duplicate');
  new KubeConfigMap(duplicate, 'one', { metadata: { name: 'same' } });
  new KubeConfigMap(duplicate, 'two', { metadata: { name: 'same' } });
  await assert.rejects(compileCdk8sChart(duplicate), TimonelError);

  const drift = new Chart(new App(), 'drift');
  Reflect.construct(KubeConfigMap, [
    drift,
    'config',
    { kind: 'Other', metadata: { name: 'config' } },
  ]);
  await assert.rejects(compileCdk8sChart(drift), TimonelError);

  const original = Object.getOwnPropertyDescriptor(ApiObject.prototype, 'toJson');
  assert.ok(original);
  const chart = new Chart(new App(), 'base');
  new KubeConfigMap(chart, 'config');
  try {
    Object.defineProperty(ApiObject.prototype, 'toJson', { value: () => ({}) });
    await assert.rejects(compileCdk8sChart(chart), TimonelError);
  } finally {
    Object.defineProperty(ApiObject.prototype, 'toJson', original);
  }
});

test('custom resource admission snapshots data-only options and rejects changed serializers', async () => {
  let accessed = false;
  const accessor = {
    ...widgetOptions,
    get schema() {
      accessed = true;
      return widgetOptions.schema;
    },
  };
  assert.throws(() => defineCustomResource(Widget, accessor), TimonelError);
  assert.equal(accessed, false);
  const options = { ...widgetOptions };
  const create = defineCustomResource(Widget, options);
  options.kind = 'Different';
  const chart = new Chart(new App(), 'snapshot');
  const widget = create(chart, 'widget', { replicas: 1, message: 'data' });
  assert.equal((await compileCdk8sChart(chart)).length, 1);
  Object.defineProperty(widget, 'toJson', { value: () => ({}) });
  await assert.rejects(compileCdk8sChart(chart), TimonelError);
});

test('custom resource serializers cannot add an unmatched resource identity', async () => {
  const create = defineCustomResource(Widget, widgetOptions);
  const chart = new Chart(new App(), 'identity');
  create(chart, 'widget', { replicas: 1, message: 'data' });
  const config = new KubeConfigMap(chart, 'config', { metadata: { name: 'config' } });
  // A changed identity must not silently escape the matching and validation step.
  Object.defineProperty(config, 'kind', { value: 'Different' });
  await assert.rejects(compileCdk8sChart(chart), TimonelError);
});

test('rejects pinned generated resources with transitive untyped regions', async () => {
  const constructors = [
    [KubeControllerRevision, { revision: 1, data: { untyped: 'data' } }],
    [KubeStorageVersionV1Alpha1, { spec: { untyped: 'data' } }],
    [
      KubeDeviceClass,
      {
        spec: { config: [{ opaque: { driver: 'example.org', parameters: { untyped: 'data' } } }] },
      },
    ],
    [
      KubeResourceClaim,
      {
        spec: {
          devices: {
            config: [{ opaque: { driver: 'example.org', parameters: { untyped: 'data' } } }],
          },
        },
      },
    ],
    [
      KubeResourceClaimTemplate,
      {
        spec: {
          spec: {
            devices: {
              config: [{ opaque: { driver: 'example.org', parameters: { untyped: 'data' } } }],
            },
          },
        },
      },
    ],
    [
      KubeCustomResourceDefinition,
      {
        spec: {
          group: 'example.org',
          names: { kind: 'Widget', plural: 'widgets' },
          scope: 'Namespaced',
          versions: [
            {
              name: 'v1',
              served: true,
              storage: true,
              schema: { openApiv3Schema: { type: 'object' } },
            },
          ],
        },
      },
    ],
  ] as const;
  for (const [Resource, props] of constructors) {
    const chart = new Chart(new App(), 'untyped');
    Reflect.construct(Resource, [chart, 'resource', props]);
    await assert.rejects(compileCdk8sChart(chart), TimonelError, Resource.name);
  }
  const managed = new Chart(new App(), 'managed');
  new KubeConfigMap(managed, 'config', {
    metadata: { managedFields: [{ fieldsV1: { untyped: 'data' } }] },
  });
  await assert.rejects(compileCdk8sChart(managed), TimonelError);
  const ordinary = new Chart(new App(), 'ordinary');
  new KubeConfigMap(ordinary, 'config', {
    data: { managedFields: 'literal data', fieldsV1: 'literal data' },
  });
  assert.equal((await compileCdk8sChart(ordinary)).length, 1);
});

test('ConfigMap field bindings reject raw source, duplicates and absent defaults', async () => {
  const chart = new Chart(new App(), 'bound');
  const config = new KubeConfigMap(chart, 'config', { data: { message: 'default' } });
  assert.throws(
    () => Reflect.apply(bindConfigMapData, undefined, [config, 'message', '{{ fail "raw" }}']),
    TimonelError,
  );
  assert.throws(
    () =>
      Reflect.apply(bindConfigMapData, undefined, [
        Object.create(KubeConfigMap.prototype),
        'message',
        literal('valid'),
      ]),
    TimonelError,
  );
  bindConfigMapData(config, 'message', literal('valid'));
  assert.throws(() => bindConfigMapData(config, 'message', literal('duplicate')), TimonelError);
  const files = await compileCdk8sChart(chart);
  assert.equal(files.length, 1);
  assert.match(files[0]?.content ?? '', /mustToJson/);
  assert.equal(chart.node.children.length, 1);
  bindConfigMapData(config, 'absent', literal('value'));
  await assert.rejects(compileCdk8sChart(chart), TimonelError);
});

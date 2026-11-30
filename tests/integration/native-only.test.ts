import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { parseAllDocuments } from 'yaml';
import {
  bindConfigMapData,
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  Component,
  defineCustomResource,
  Expression,
  TimonelError,
  ValueSchema,
  valuesRef,
} from 'timonel';
import { cdk8sFixture } from '../fixtures/native/cdk8s-chart.ts';
import { Widget, widgetOptions } from '../fixtures/native/custom-widget.ts';

interface NativeValues {
  message: string;
  profile: string;
  worker: { enabled: boolean; message: string };
}

function documents(rendered: string): unknown[] {
  return parseAllDocuments(rendered)
    .map((doc) => {
      assert.deepEqual(doc.errors, []);
      const value: unknown = doc.toJS();
      return value;
    })
    .filter((value) => value !== null);
}

function resourceData(resources: readonly unknown[], kind: string, name: string): object {
  const resource = resources.find(
    (value) =>
      value !== null &&
      typeof value === 'object' &&
      'kind' in value &&
      value.kind === kind &&
      'metadata' in value &&
      value.metadata !== null &&
      typeof value.metadata === 'object' &&
      'name' in value.metadata &&
      value.metadata.name === name,
  );
  assert.ok(resource && typeof resource === 'object');
  return resource;
}

test('native-only chart compiles typed custom resources and defers fields to real Helm', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-native-only-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chartPath = join(dir, 'fleet');
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { env, cwd: dir, encoding: 'utf8', timeout: 30_000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);

  const fixture = cdk8sFixture();
  const values = valuesRef<NativeValues>();
  bindConfigMapData(fixture.config, 'multiline', values.field('message'));
  bindConfigMapData(fixture.config, 'yes', Expression.upper(values.field('profile')));
  const createWidget = defineCustomResource(Widget, widgetOptions);
  const widget = createWidget(fixture.chart, 'native-widget', {
    replicas: 0,
    message: 'custom {{ fail "literal" }}',
  });
  widget.node.addDependency(fixture.config);
  const childResources = new Chart(fixture.app, 'worker');
  const childConfig = new KubeConfigMap(childResources, 'config', {
    metadata: { name: 'worker-config' },
    data: { message: 'static-placeholder' },
  });
  bindConfigMapData(childConfig, 'message', valuesRef<{ message: string }>().field('message'));
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: { enabled: true, message: 'child-default' },
  });
  const defaults = {
    message: 'hello',
    profile: 'dev',
    worker: { enabled: true, message: 'child-override' },
  } satisfies NativeValues;
  const schema = ValueSchema.read(
    Buffer.from(
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        required: ['message', 'profile', 'worker'],
        properties: {
          message: { type: 'string' },
          profile: { type: 'string' },
          worker: {
            type: 'object',
            additionalProperties: false,
            required: ['enabled', 'message'],
            properties: {
              enabled: { type: 'boolean' },
              message: { type: 'string' },
              global: { type: 'object', additionalProperties: false },
            },
          },
        },
      }),
    ),
  );
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
    values: defaults,
    valuesSchema: schema,
    dependencies: [{ chart: child, conditions: ['worker.enabled'] }],
  });
  const options = {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    components: [
      new Component({ id: 'fleet', chart: root, resources: fixture.chart }),
      new Component({ id: 'worker', chart: child, resources: childResources }),
    ],
  };
  const artifact = await buildArtifact(root, options);
  assert.deepEqual(await buildArtifact(root, options), artifact);
  assert.deepEqual(artifact.manifest.locks, []);
  assert.ok(artifact.files.every((file) => 'content' in file && !file.path.endsWith('.tgz')));
  assert.ok(artifact.files.some((file) => file.path === 'charts/worker/templates/resources.yaml'));
  assert.deepEqual(
    await buildArtifact(root, { ...options, components: [...options.components].reverse() }),
    artifact,
  );
  await assert.rejects(
    buildArtifact(root, { ...options, overlay: { message: 123 } }),
    TimonelError,
  );
  for (const file of artifact.files) {
    assert.ok('content' in file);
    const destination = join(chartPath, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.content);
  }
  assert.match(
    run('lint', chartPath, '--strict', '--kube-version', '1.35.0'),
    /0 chart\(s\) failed/,
  );
  const render = (path: string, ...extra: string[]) =>
    documents(
      run('template', 'fleet', path, '--dry-run=client', '--kube-version', '1.35.0', ...extra),
    );
  const verify = (
    resources: readonly unknown[],
    message: string,
    profile: string,
    childMessage: string | false = 'child-override',
  ) => {
    assert.equal(resources.length, childMessage === false ? 5 : 6);
    if (childMessage !== false) {
      const child = resourceData(resources, 'ConfigMap', 'worker-config');
      assert.ok('data' in child);
      assert.deepEqual(child.data, { message: childMessage });
    }
    const config = resourceData(resources, 'ConfigMap', 'fleet-config');
    assert.ok('data' in config);
    assert.deepEqual(config.data, {
      yes: profile,
      zero: '001',
      multiline: message,
      template: '{{ fail "data only" }}',
      'odd.key': 'a"\\b😀',
    });
    const custom = resourceData(resources, 'Widget', 'native-widget');
    assert.ok('spec' in custom);
    assert.deepEqual(custom.spec, { replicas: 0, message: 'custom {{ fail "literal" }}' });
    resourceData(resources, 'Deployment', 'fleet-worker');
    resourceData(resources, 'Service', 'fleet-worker');
    resourceData(resources, 'ServiceAccount', 'fleet-account');
  };
  verify(render(chartPath), 'hello', 'DEV');
  const overrides = join(dir, 'overrides.json');
  const message = '{{ fail "injected" }}\nsecond line';
  await writeFile(
    overrides,
    JSON.stringify({ message, profile: 'prod', worker: { message: 'scoped-child' } }),
  );
  verify(render(chartPath, '-f', overrides), message, 'PROD', 'scoped-child');
  for (const wrong of [123, true, null, [], {}]) {
    await writeFile(overrides, JSON.stringify({ message: wrong }));
    assert.throws(
      () => render(chartPath, '-f', overrides),
      /values don't meet the specifications of the schema\(s\)/,
    );
  }
  await writeFile(overrides, JSON.stringify({ message: '', profile: '' }));
  verify(render(chartPath, '-f', overrides), '', '');
  await writeFile(overrides, JSON.stringify({ worker: { enabled: false } }));
  verify(render(chartPath, '-f', overrides), 'hello', 'DEV', false);
  // Compilation does not mutate the caller-owned resources or their static defaults.
  const original: unknown = fixture.config.toJson();
  assert.ok(original && typeof original === 'object' && 'data' in original);
  assert.deepEqual(original.data, {
    yes: 'yes',
    zero: '001',
    multiline: 'first\nsecond\n',
    template: '{{ fail "data only" }}',
    'odd.key': 'a"\\b😀',
  });
  assert.match(run('package', chartPath, '--destination', dir), /fleet-1\.0\.0\.tgz/);
  verify(render(join(dir, 'fleet-1.0.0.tgz')), 'hello', 'DEV');
});

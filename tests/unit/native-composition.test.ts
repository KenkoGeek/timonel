import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Chart } from 'cdk8s';
import {
  CapabilityProfile,
  ChartDefinition,
  Component,
  PortContract,
  compile,
  compileChartFiles,
  importChart,
  rigChart,
  TimonelError,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { readRigDefinition } from '../../dist/compiler/rig.js';
import { KubeConfigMap } from '../../dist/integrations/cdk8s/compat/index.js';

function definition(name: string, child?: ChartDefinition) {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name, version: '1.0.0' },
    ...(child === undefined ? {} : { dependencies: [{ chart: child }] }),
  });
}

const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });

test('associates native resources by exact definition and preserves physical chart placement', async () => {
  const child = definition('child');
  const root = definition('root', child);
  const app = new App();
  const parent = new Chart(app, 'parent');
  const nested = new Chart(parent, 'nested');
  new KubeConfigMap(parent, 'parent-config', { metadata: { name: 'parent-config' } });
  new KubeConfigMap(nested, 'child-config', { metadata: { name: 'child-config' } });
  const components = [
    new Component({ id: 'root', chart: root, resources: parent }),
    new Component({ id: 'child', chart: child, resources: nested }),
  ];
  const files = await compileChartFiles(root, undefined, components);
  const paths = files.map((file) => file.path);
  assert.deepEqual(paths, [
    'Chart.yaml',
    'charts/child/Chart.yaml',
    'charts/child/templates/resources.yaml',
    'charts/child/values.yaml',
    'templates/resources.yaml',
    'values.yaml',
  ]);
  assert.deepEqual(await compileChartFiles(root, undefined, [...components].reverse()), files);
  const result = await compile(root, { capabilities, components });
  assert.deepEqual(result.files, files);
  assert.equal(parent.toJson().length, 1);
  assert.equal(nested.toJson().length, 1);
  assert.ok(Object.isFrozen(result.files));
});

test('rejects ambiguous, unreachable and unvalidated component inputs', async () => {
  const child = definition('child');
  const root = definition('root', child);
  const app = new App();
  const resources = new Chart(app, 'resources');
  const one = new Component({ id: 'root', chart: root, resources });
  const cases: unknown[] = [
    [one, one],
    [one, new Component({ id: 'other', chart: root })],
    [one, new Component({ id: 'root', chart: child })],
    [one, new Component({ id: 'child', chart: child, resources })],
    [new Component({ id: 'unreachable', chart: definition('root') })],
    [Object.create(Component.prototype)],
    new Proxy([one], {}),
    Array(1),
    null,
  ];
  for (const input of cases) {
    await assert.rejects(
      async () => Reflect.apply(compileChartFiles, undefined, [root, undefined, input]),
      TimonelError,
    );
  }
  let read = false;
  const accessor: unknown[] = [];
  Object.defineProperty(accessor, '0', {
    enumerable: true,
    get() {
      read = true;
      return one;
    },
  });
  await assert.rejects(
    async () => Reflect.apply(compileChartFiles, undefined, [root, undefined, accessor]),
    TimonelError,
  );
  assert.equal(read, false);
  const port = new PortContract({
    name: 'endpoint',
    direction: 'output',
    type: 'string',
    sensitivity: 'public',
    presence: 'required',
  });
  await assert.rejects(
    compileChartFiles(root, undefined, [
      new Component({ id: 'ports', chart: root, ports: [port] }),
    ]),
    TimonelError,
  );
  const list = [one];
  const snapshot = readRigDefinition({ chart: root, capabilities, components: list });
  list.pop();
  assert.deepEqual(snapshot.components, [one]);
  assert.ok(Object.isFrozen(snapshot.components));
});

test('bounds physical placements even in a shared native DAG with no imported values', async () => {
  let shared = definition('leaf');
  for (let level = 0; level < 14; level++) {
    const left = definition('left-' + level, shared);
    const right = definition('right-' + level, shared);
    shared = new ChartDefinition({
      kind: 'umbrella',
      metadata: { name: 'group-' + level, version: '1.0.0' },
      dependencies: [{ chart: left }, { chart: right }],
    });
  }
  await assert.rejects(
    compileChartFiles(shared),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'CHART_ARCHIVE_LIMIT',
  );
});

test('synthesizes shared definitions once and vendors aliases once per parent', async () => {
  const leaf = definition('leaf');
  const left = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'left', version: '1.0.0' },
    dependencies: [
      { chart: leaf, alias: 'one' },
      { chart: leaf, alias: 'two' },
    ],
  });
  const right = definition('right', leaf);
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'root', version: '1.0.0' },
    dependencies: [{ chart: left }, { chart: right }],
  });
  let calls = 0;
  class ObservedChart extends Chart {
    override toJson(): unknown[] {
      calls++;
      return super.toJson();
    }
  }
  const resources = new ObservedChart(new App(), 'leaf');
  new KubeConfigMap(resources, 'config', { metadata: { name: 'shared-config' } });
  const files = await compileChartFiles(root, undefined, [
    new Component({ id: 'leaf', chart: leaf, resources }),
  ]);
  assert.equal(calls, 1);
  const templates = files.filter((file) => file.path.endsWith('/templates/resources.yaml'));
  assert.deepEqual(
    templates.map((file) => file.path),
    [
      'charts/left/charts/leaf/templates/resources.yaml',
      'charts/right/charts/leaf/templates/resources.yaml',
    ],
  );
  const first = templates[0];
  const second = templates[1];
  assert.ok(first && second && 'content' in first && 'content' in second);
  assert.equal(first.content, second.content);
});

test('rig keeps standard acquisition offline during real chart synthesis', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'timonel-native-offline-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'artifacts'));
  await mkdir(join(project, 'cache'));
  const attempts: Promise<unknown>[] = [];
  class ImportingChart extends Chart {
    override toJson(): unknown[] {
      attempts.push(
        importChart(
          { kind: 'local', path: 'blocked.tgz', digest: sha256('fixture') },
          {
            projectRoot: project,
            cacheRoot: join(project, 'cache'),
            helmExecutable: '/absent/helm',
          },
        ).then(
          () => 'unexpected acquisition',
          (error: unknown) => error,
        ),
      );
      return super.toJson();
    }
  }
  const root = definition('root');
  const resources = new ImportingChart(new App(), 'root');
  new KubeConfigMap(resources, 'config');
  const components = [new Component({ id: 'root', chart: root, resources })];
  await rigChart(root, { capabilities, components }, { project, directory: 'artifacts' });
  assert.equal(attempts.length, 1);
  const failure = await attempts[0];
  assert.ok(failure instanceof TimonelError);
  assert.equal(failure.diagnostic.code, 'CHART_OFFLINE_ACQUISITION_BLOCKED');
});

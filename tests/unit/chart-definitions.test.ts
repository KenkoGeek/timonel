import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDocument } from 'yaml';
import {
  ChartDefinition,
  compileChartDefinitions,
  TimonelError,
  type NativeChartFile,
  type ChartKind,
} from 'timonel';
import { dependencyTree } from '../fixtures/native/dependency-tree.ts';

function read(
  files: readonly NativeChartFile[],
  path: string,
  version: '1.1' | '1.2' = '1.2',
): unknown {
  const file = files.find((entry) => entry.path === path);
  assert.ok(file, path);
  const document = parseDocument(file.content, { version, uniqueKeys: true });
  assert.deepEqual(document.errors, [], path);
  return document.toJS();
}

for (const kind of ['application', 'library', 'umbrella'] as const satisfies readonly ChartKind[]) {
  test(`maps ${kind} to stable Helm v2 metadata`, () => {
    const definition = new ChartDefinition({
      kind,
      metadata: { name: 'fixture', version: '1.0.0-rc.1+build.2', appVersion: '001' },
    });
    const files = compileChartDefinitions(definition);
    for (const version of ['1.1', '1.2'] as const) {
      assert.deepEqual(read(files, 'Chart.yaml', version), {
        apiVersion: 'v2',
        name: 'fixture',
        version: '1.0.0-rc.1+build.2',
        appVersion: '001',
        type: kind === 'library' ? 'library' : 'application',
      });
    }
    assert.deepEqual(read(files, 'values.yaml'), {});
  });
}

test('emits three nested dependency levels and vendors repeated aliases only once', () => {
  const definition = dependencyTree();
  const files = compileChartDefinitions(definition);
  assert.deepEqual(
    files.map((file) => file.path),
    [
      'Chart.yaml',
      'values.yaml',
      'Chart.lock',
      'charts/platform/Chart.yaml',
      'charts/platform/values.yaml',
      'charts/platform/Chart.lock',
      'charts/platform/charts/worker/Chart.yaml',
      'charts/platform/charts/worker/values.yaml',
      'charts/platform/charts/worker/Chart.lock',
      'charts/platform/charts/worker/charts/helpers/Chart.yaml',
      'charts/platform/charts/worker/charts/helpers/values.yaml',
    ],
  );
  assert.deepEqual(read(files, 'charts/platform/Chart.yaml'), {
    apiVersion: 'v2',
    name: 'platform',
    version: '1.2.0',
    type: 'application',
    dependencies: [
      {
        name: 'worker',
        version: '2.1.0-rc.1+build.7',
        repository: '',
        alias: 'primary',
        condition: 'primary.enabled,fallback.enabled',
        tags: ['workers'],
        'import-values': ['defaults', { child: 'settings', parent: 'workerSettings' }],
      },
      {
        name: 'worker',
        version: '2.1.0-rc.1+build.7',
        repository: '',
        alias: 'secondary',
        condition: 'secondary.enabled',
        tags: ['workers'],
      },
      {
        name: 'worker',
        version: '2.1.0-rc.1+build.7',
        repository: '',
        alias: 'tagged',
        tags: ['workers', 'optional'],
      },
    ],
  });
  assert.deepEqual(read(files, 'values.yaml'), {
    global: { region: 'root-region', account: '00123' },
    tags: { workers: false, optional: false },
  });
  assert.deepEqual(read(files, 'charts/platform/charts/worker/values.yaml'), {
    enabled: true,
    global: { region: 'worker-region' },
    exports: { defaults: { concurrency: 3 } },
    settings: { queues: ['critical', 'normal'], retries: 0, enabled: false },
  });
  assert.deepEqual(read(files, 'charts/platform/charts/worker/charts/helpers/Chart.yaml'), {
    apiVersion: 'v2',
    name: 'helpers',
    version: '1.0.0',
    type: 'library',
  });
  assert.ok(Object.isFrozen(files));
  assert.ok(files.every(Object.isFrozen));
  assert.deepEqual(compileChartDefinitions(dependencyTree()), files);
});

test('preserves full supported metadata and excludes authoring-only fields', () => {
  const definition = dependencyTree();
  const files = compileChartDefinitions(definition);
  assert.deepEqual(read(files, 'Chart.yaml', '1.1'), {
    ...definition.metadata,
    apiVersion: 'v2',
    type: 'application',
    dependencies: [{ name: 'platform', version: '1.2.0', repository: '' }],
  });
});

test('rejects invalid names, versions and duplicate aliases', () => {
  for (const metadata of [
    { name: '../escape', version: '1.0.0' },
    { name: 'fixture', version: 'latest' },
    { name: 'fixture', version: '^1.0.0' },
    { name: 'fixture', version: 'v1.0.0' },
  ])
    assert.throws(() => new ChartDefinition({ kind: 'application', metadata }), TimonelError);
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'child', version: '1.0.0' },
  });
  assert.throws(
    () =>
      new ChartDefinition({
        kind: 'umbrella',
        metadata: { name: 'parent', version: '1.0.0' },
        dependencies: [
          { chart: child, alias: 'same' },
          { chart: child, alias: 'same' },
        ],
      }),
    TimonelError,
  );
});

test('rejects forged chart objects and unsafe dependency paths', () => {
  const forged = Object.assign(Object.create(ChartDefinition.prototype), {
    kind: 'application',
    metadata: { name: '../../../outside', version: '1.0.0' },
    values: {},
    dependencies: [],
  });
  assert.equal(ChartDefinition.is(forged), false);
  assert.throws(() => Reflect.apply(compileChartDefinitions, undefined, [forged]), TimonelError);
  assert.throws(
    () =>
      Reflect.construct(ChartDefinition, [
        {
          kind: 'umbrella',
          metadata: { name: 'parent', version: '1.0.0' },
          dependencies: [{ chart: forged }],
        },
      ]),
    TimonelError,
  );
});

test('rejects malformed configuration and array holes without invoking accessors', () => {
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'child', version: '1.0.0' },
  });
  const base = { kind: 'umbrella', metadata: { name: 'parent', version: '1.0.0' } };
  const sparse: unknown[] = [];
  sparse.length = 1;
  let reads = 0;
  const getter = {
    get name() {
      reads += 1;
      return 'parent';
    },
    version: '1.0.0',
  };
  for (const options of [
    { ...base, values: null },
    { ...base, metadata: { ...base.metadata, maintainers: sparse } },
    { ...base, dependencies: [{ chart: child, importValues: sparse }] },
    { ...base, dependencies: sparse },
    { ...base, metadata: getter },
    { ...base, metadata: { ...base.metadata, annotations: [] } },
    { ...base, dependencies: [{ chart: child, importValues: [null] }] },
  ])
    assert.throws(() => Reflect.construct(ChartDefinition, [options]), TimonelError);
  assert.equal(reads, 0);
  assert.equal(ChartDefinition.is(child), true);
});

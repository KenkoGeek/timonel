import assert from 'node:assert/strict';
import test from 'node:test';
import { ChartDefinition, compileChartDefinitions, TimonelError } from 'timonel';
import { composeNativeChart } from '../../dist/compiler/chart.js';

const metadata = (name: string) => ({ name, version: '1.0.0' });
const library = new ChartDefinition({ kind: 'library', metadata: metadata('helpers') });
const worker = new ChartDefinition({
  kind: 'application',
  metadata: metadata('worker'),
  dependencies: [{ chart: library }],
});
const branch = (name: string) =>
  new ChartDefinition({
    kind: 'umbrella',
    metadata: metadata(name),
    dependencies: [
      { chart: worker, alias: 'primary' },
      { chart: worker, alias: 'secondary' },
    ],
  });
const root = new ChartDefinition({
  kind: 'umbrella',
  metadata: metadata('fleet'),
  dependencies: [{ chart: branch('a') }, { chart: branch('b') }],
});

test('assembles native templates at each physical location without duplicating aliases', () => {
  const calls = new Map<ChartDefinition, number>();
  const generated = '{{ print "data" }}\n';
  const files = composeNativeChart(root, (chart) => {
    calls.set(chart, (calls.get(chart) ?? 0) + 1);
    if (chart === worker) return [{ path: 'templates/resources.yaml', content: generated }];
    if (chart === library)
      return [{ path: 'templates/_helper.tpl', content: '{{ define "fleet.helper" }}ok{{ end }}' }];
    return [];
  });
  assert.equal(calls.get(worker), 1);
  assert.equal(calls.get(library), 1);
  assert.deepEqual(
    files.filter((f) => f.path.endsWith('resources.yaml')).map((f) => f.path),
    [
      'charts/a/charts/worker/templates/resources.yaml',
      'charts/b/charts/worker/templates/resources.yaml',
    ],
  );
  assert.ok(
    files.filter((f) => f.path.endsWith('resources.yaml')).every((f) => f.content === generated),
  );
  assert.equal(files.filter((f) => f.path.endsWith('_helper.tpl')).length, 2);
  assert.deepEqual(
    files.filter((f) => !f.path.includes('/templates/')),
    [...compileChartDefinitions(root)].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
  );
  assert.ok(Object.isFrozen(files) && files.every(Object.isFrozen));
  assert.deepEqual(
    files.map((f) => f.path),
    files.map((f) => f.path).sort(),
  );
});

test('rejects template paths that escape the chart, replace metadata or violate library semantics', () => {
  for (const path of [
    'Chart.yaml',
    'charts/other/Chart.yaml',
    'templates/../Chart.yaml',
    'templates/a\\b.yaml',
    'templates/a//b.yaml',
    'templates/CON.yaml',
    'templates/con.yaml',
    'templates/a.',
    'templates/',
    'templates/.hidden',
  ]) {
    assert.throws(() => composeNativeChart(worker, () => [{ path, content: 'x' }]), TimonelError);
  }
  assert.throws(
    () => composeNativeChart(library, () => [{ path: 'templates/resource.yaml', content: 'x' }]),
    TimonelError,
  );
});

test('rejects duplicate files and file-directory conflicts in any emission order', () => {
  const first = { path: 'templates/a', content: 'one' };
  const second = { path: 'templates/a/b.yaml', content: 'two' };
  for (const files of [
    [first, first],
    [first, second],
    [second, first],
  ]) {
    assert.throws(
      () => composeNativeChart(worker, () => files),
      (error: unknown) =>
        error instanceof TimonelError && error.diagnostic.code === 'CHART_FILE_COLLISION',
    );
  }
});

test('snapshots emitter output and sorts paths, never executing content or accessors', () => {
  const files = [
    { path: 'templates/z.yaml', content: '{{ value }}' },
    { path: 'templates/a.yaml', content: 'false\n' },
  ];
  const chart = new ChartDefinition({ kind: 'application', metadata: metadata('standalone') });
  const artifact = composeNativeChart(chart, () => files);
  files[0]!.content = 'changed';
  assert.equal(artifact.find((f) => f.path === 'templates/z.yaml')?.content, '{{ value }}');
  assert.deepEqual(
    artifact.map((f) => f.path),
    ['Chart.yaml', 'templates/a.yaml', 'templates/z.yaml', 'values.yaml'],
  );
  let called = false;
  const accessor = {
    get path() {
      called = true;
      return 'templates/a.yaml';
    },
    content: 'x',
  };
  assert.throws(() => composeNativeChart(chart, () => [accessor]), TimonelError);
  assert.equal(called, false);
});

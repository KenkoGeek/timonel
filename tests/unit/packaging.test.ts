import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ChartDefinition,
  compileChartDefinitions,
  compileChartFiles,
  literal,
  TimonelError,
  type ChartPackagingOptions,
} from 'timonel';

function chart(packaging: ChartPackagingOptions, kind: 'application' | 'library' = 'application') {
  return new ChartDefinition({ kind, metadata: { name: 'fixture', version: '1.0.0' }, packaging });
}

test('rejects packaging path traversal, reserved locations, duplicate paths and non-exact exclusions', () => {
  for (const path of [
    '../templates/evil.yaml',
    '/etc/passwd',
    'templates/evil.yaml',
    'crds/evil.yaml',
    'charts/evil.tgz',
    'Chart.yaml',
    'chart.yaml',
    'notes.txt',
    'foo/values.schema.json',
    'x.tgz',
    'x.prov',
    'a/../../b',
    'a\\b',
    '.helmignore',
    'a/*',
    'a//b',
    'con.txt',
    'a/..',
    'a/hidden.',
    'A.txt',
  ])
    assert.throws(() => chart({ assets: [{ path, content: 'data' }] }), TimonelError, path);
  for (const assets of [
    [
      { path: 'a', content: 'x' },
      { path: 'a', content: 'y' },
    ],
    [
      { path: 'a', content: 'x' },
      { path: 'a/b', content: 'y' },
    ],
  ])
    assert.throws(() => chart({ assets }), TimonelError);
  for (const ignoreAssets of [['missing.txt'], ['*.txt'], ['a.txt', 'a.txt']])
    assert.throws(
      () => chart({ assets: [{ path: 'a.txt', content: 'data' }], ignoreAssets }),
      TimonelError,
    );
});

test('rejects recognizable manifest smuggling even in data assets', () => {
  for (const content of [
    'apiVersion: v1\nkind: ConfigMap\n',
    '{"apiVersion":"v1","kind":"Secret"}',
    'safe: true\n---\napiVersion: v1\nkind: Pod\n',
    'nested: [{apiVersion: v1, kind: Pod}]',
    'base: &base {apiVersion: v1}\nmanifest: {<<: *base, kind: Pod}',
    'api: &key apiVersion\n*key: v1\nkind: Pod',
  ])
    assert.throws(() => chart({ assets: [{ path: 'data.txt', content }] }), TimonelError);
  assert.doesNotThrow(() =>
    chart({ assets: [{ path: 'data.txt', content: '{{ fail "inert" }}' }] }),
  );
});

test('snapshots packaging inputs and does not invoke accessors', async () => {
  const assets = [{ path: 'file.txt', content: 'original' }];
  const ignoreAssets = ['file.txt'];
  const notes = [literal('original')];
  const root = chart({ assets, ignoreAssets, notes });
  assets[0]!.content = 'modified';
  ignoreAssets.length = 0;
  notes.length = 0;
  const files = await compileChartFiles(root);
  assert.equal(
    files.find(
      (file) => file.path === 'assets/file.txt' && 'content' in file && file.content === 'original',
    )?.path,
    'assets/file.txt',
  );
  assert.ok(files.some((file) => file.path === 'templates/NOTES.txt'));
  assert.ok(files.some((file) => file.path === '.helmignore'));
  assert.ok(Object.isFrozen(root.packaging.assets));
  let accessed = false;
  assert.throws(
    () =>
      chart({
        get assets() {
          accessed = true;
          return [];
        },
      }),
    TimonelError,
  );
  assert.equal(accessed, false);
  assert.throws(
    () =>
      chart({
        assets: [
          {
            path: 'file.txt',
            get content() {
              accessed = true;
              return 'bad';
            },
          },
        ],
      }),
    TimonelError,
  );
  assert.equal(accessed, false);
  assert.throws(() => chart({ notes: [literal('note')] }, 'library'), TimonelError);
  assert.throws(
    () => Reflect.apply(chart, undefined, [{ notes: ['{{ fail "raw" }}'] }]),
    TimonelError,
  );
  assert.throws(
    () =>
      Reflect.apply(chart, undefined, [
        { files: [{ path: 'templates/evil.yaml', content: 'raw' }] },
      ]),
    TimonelError,
  );
});

test('propagates exact ignore rules across all native placements and emits locks once per owner', () => {
  const leaf = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'leaf', version: '1.0.0' },
    packaging: {
      assets: [{ path: 'drop.txt', content: 'drop' }],
      ignoreAssets: ['drop.txt'],
    },
  });
  const mid = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'mid', version: '1.0.0' },
    dependencies: [{ chart: leaf }],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'root', version: '1.0.0' },
    dependencies: [
      { chart: mid, alias: 'left' },
      { chart: mid, alias: 'right' },
    ],
  });
  const files = compileChartDefinitions(root);
  const read = (path: string) => files.find((file) => file.path === path)?.content;
  assert.equal(read('.helmignore'), 'charts/mid/charts/leaf/assets/drop.txt\n');
  assert.equal(read('charts/mid/.helmignore'), 'charts/leaf/assets/drop.txt\n');
  assert.equal(read('charts/mid/charts/leaf/.helmignore'), 'assets/drop.txt\n');
  assert.equal(files.filter((file) => file.path.endsWith('Chart.lock')).length, 2);
});

test('rejects byte-changing asset prefixes and malformed dependency text', () => {
  for (const content of ['\uFEFFdata', 'bad\0data', '\uD800', 'x'.repeat(1024 * 1024 + 1)]) {
    assert.throws(() => chart({ assets: [{ path: 'data.txt', content }] }), TimonelError);
  }
  const worker = chart({});
  for (const tag of ['bad\u00A0space', 'bad\u0085space', 'bad\u200Bspace', 'bad\uD800']) {
    assert.throws(
      () =>
        new ChartDefinition({
          kind: 'umbrella',
          metadata: { name: 'root', version: '1.0.0' },
          dependencies: [{ chart: worker, tags: [tag] }],
        }),
      TimonelError,
    );
  }
  assert.throws(
    () =>
      new ChartDefinition({
        kind: 'umbrella',
        metadata: { name: 'root', version: '1.0.0' },
        dependencies: [{ chart: worker, conditions: ['x.\u200B'] }],
      }),
    TimonelError,
  );
});

test('counts repeated physical asset placements against the combined packaging budget', () => {
  const leaf = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'leaf', version: '1.0.0' },
    packaging: { assets: [{ path: 'data.txt', content: 'x'.repeat(1024 * 1024) }] },
  });
  const dependencies = Array.from({ length: 129 }, (_, index) => ({
    chart: new ChartDefinition({
      kind: 'umbrella',
      metadata: { name: 'branch-' + index, version: '1.0.0' },
      dependencies: [{ chart: leaf }],
    }),
  }));
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'root', version: '1.0.0' },
    dependencies,
  });
  assert.throws(
    () => compileChartDefinitions(root),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'CHART_ARCHIVE_LIMIT',
  );
});

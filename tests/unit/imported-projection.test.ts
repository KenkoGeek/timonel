import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  ChartDefinition,
  compileChartFiles,
  SupplementalContract,
  TimonelError,
  type DiagnosticCode,
  type ImportedChart,
} from 'timonel';
import { assertPortableChartPaths } from '../../dist/compiler/portable-paths.js';
import { importedDependencyFiles } from '../../dist/compiler/imported-dependencies.js';
import { projectImportedValues } from '../../dist/integrations/helm/imported-values-projection.js';
import { fixture, schema } from '../fixtures/importer/mixed-chart.ts';
import { tarBytes } from '../fixtures/importer/archive.ts';

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;
function root(chart: ImportedChart) {
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart }],
  });
}
const absent = '/nonexistent/helm';
const childSchema = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: { global: { type: 'object', additionalProperties: false } },
});
function child(name: string, location: string, document: string = childSchema) {
  return [
    {
      name: location + '/Chart.yaml',
      content: 'apiVersion: v2\nname: ' + name + '\nversion: 1.0.0\n',
    },
    { name: location + '/values.schema.json', content: document },
  ];
}

test('portable inventory rejects duplicates, case aliases and file-directory conflicts in either order', () => {
  for (const paths of [
    ['Chart.yaml', 'Chart.yaml'],
    ['charts/Worker/Chart.yaml', 'charts/worker/values.yaml'],
    ['charts/worker', 'charts/worker/Chart.yaml'],
    ['charts/WORKER', 'charts/worker/Chart.yaml'],
  ]) {
    for (const entries of [paths, [...paths].reverse()])
      assert.throws(
        () => assertPortableChartPaths(entries.map((path) => ({ path }))),
        code('CHART_FILE_COLLISION'),
      );
  }
  assert.doesNotThrow(() =>
    assertPortableChartPaths(
      ['charts/worker/Chart.yaml', 'charts/worker/values.yaml'].map((path) => ({ path })),
    ),
  );
});

test('effective projection rejects competing imported locks before Helm execution', async (t) => {
  const { imported } = await fixture(t, schema, [
    { name: 'worker/Chart.lock', content: 'dependencies: []\n' },
    { name: 'worker/requirements.lock', content: 'dependencies: []\n' },
  ]);
  await assert.rejects(
    compileChartFiles(root(imported), undefined, undefined, absent),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
});

test('effective projection rejects supplemental authoring contracts instead of silently discarding them', async (t) => {
  const { imported, bytes } = await fixture(t, {
    type: 'object',
    additionalProperties: false,
    properties: { feature: true },
  });
  const view = imported.withContracts([
    SupplementalContract.read('/properties/feature', Buffer.from('{"type":"boolean"}')),
  ]);
  assert.equal(view.schema.complete, true);
  assert.deepEqual(Buffer.from(view.readArchive()), bytes);
  await assert.rejects(
    compileChartFiles(root(view), undefined, undefined, absent),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
});

test('effective projection rejects external transitive references even in unused definitions', async (t) => {
  const external = JSON.stringify({
    type: 'object',
    additionalProperties: false,
    definitions: {
      unused: { $ref: 'https://example.invalid/schema.json' },
    },
  });
  for (const packed of [false, true]) {
    const extra = packed
      ? [
          {
            name: 'worker/charts/child-1.0.0.tgz',
            content: gzipSync(await tarBytes(child('child', 'child', external))),
          },
        ]
      : child('child', 'worker/charts/child', external);
    const { imported } = await fixture(t, schema, extra);
    await assert.rejects(
      compileChartFiles(root(imported), undefined, undefined, absent),
      code('INSPECT_SCHEMA_EXTERNAL_REFERENCE'),
    );
  }
});

test('effective projection rejects generated suffix collisions including case-folded paths', async (t) => {
  const packed = gzipSync(await tarBytes(child('queue', 'queue')));
  for (const location of [
    'queue-1.0.0.tgz.timonel-projection',
    'QUEUE-1.0.0.TGZ.timonel-projection',
  ]) {
    const { imported } = await fixture(t, schema, [
      { name: 'worker/charts/queue-1.0.0.tgz', content: packed },
      ...child('store', 'worker/charts/' + location),
    ]);
    await assert.rejects(
      compileChartFiles(root(imported), undefined, undefined, absent),
      code('CHART_FILE_COLLISION'),
    );
  }
});

test('projection preserves admitted metadata bytes, skips provenance and refuses transitive BOM schemas', async (t) => {
  const lock = '\uFEFFdependencies: []\n';
  const { imported } = await fixture(t, schema, [
    { name: 'worker/Chart.lock', content: lock },
    { name: 'worker/charts/child.prov', content: 'opaque' },
    ...child('child', 'worker/charts/child'),
    { name: 'worker/charts/child/extra.prov', content: 'nested opaque' },
  ]);
  const projected = await projectImportedValues(await importedDependencyFiles(root(imported)));
  const lockFile = projected.find((file) => file.path.endsWith('/Chart.lock'));
  assert.ok(lockFile);
  assert.deepEqual(Buffer.from(lockFile.content), Buffer.from(lock));
  assert.ok(projected.every((file) => !file.path.endsWith('.prov')));
  const bom = await fixture(
    t,
    schema,
    child('child', 'worker/charts/child', '\uFEFF' + childSchema),
  );
  await assert.rejects(
    compileChartFiles(root(bom.imported), undefined, undefined, absent),
    code('VALUE_SCHEMA_INVALID'),
  );
});

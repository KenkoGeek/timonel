import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  ChartCache,
  ChartDefinition,
  ChartLock,
  ImportedChart,
  ResolvedChartSource,
  SupplementalContract,
  TimonelError,
  compileChartDefinitions,
  compileChartFiles,
  importChart,
  type ChartDependency,
  type ChartFile,
  type ChartValues,
  type DiagnosticCode,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { composeMixedChart } from '../../dist/compiler/chart.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: { enabled: { type: 'boolean' }, count: { type: 'integer', minimum: 0 } },
};

async function fixture(t: TestContext, schemaDocument: object | undefined = schema) {
  const root = await mkdtemp(join(tmpdir(), 'timonel-mixed-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = await chartArchive([
    { name: 'worker/values.yaml', content: 'enabled: true\ncount: 0\n' },
    ...(schemaDocument === undefined
      ? []
      : [{ name: 'worker/values.schema.json', content: JSON.stringify(schemaDocument) }]),
  ]);
  const digest = sha256(bytes);
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: {
        mediaType: 'application/vnd.cncf.helm.config.v1+json',
        digest: sha256('{}'),
        size: 2,
      },
      layers: [
        {
          mediaType: 'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
          digest,
          size: bytes.length,
        },
      ],
    }),
  );
  const source = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest, manifestDigest: sha256(manifest) }],
  );
  const lock = await ChartLock.create(source, bytes, manifest);
  await new ChartCache(root).put(lock, bytes, manifest);
  const imported = await importChart(
    { kind: 'cached', lockDigest: lock.digest },
    { cacheRoot: root },
  );
  return { imported, bytes, manifest, lock };
}

function chart(dependencies: readonly ChartDependency[], values: ChartValues = {}, name = 'fleet') {
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: { name, version: '1.0.0' },
    dependencies,
    values,
  });
}

test('retains exact archive, manifest and provenance for repeated aliases and placements', async (t) => {
  const { imported, bytes, manifest, lock } = await fixture(t);
  const branch = chart(
    [
      { chart: imported, alias: 'primary' },
      { chart: imported, alias: 'secondary' },
    ],
    { primary: { count: 0 }, secondary: { enabled: false } },
    'platform',
  );
  const root = chart([{ chart: branch }]);
  assert.throws(() => compileChartDefinitions(root), code('CHART_MIXED_FILES_REQUIRED'));
  const files = await compileChartFiles(root);
  const archive = files.find((file) => 'read' in file);
  assert.ok(archive && 'read' in archive);
  assert.equal(archive.path, 'charts/platform/charts/worker-1.2.3.tgz');
  assert.equal(archive.digest, sha256(bytes));
  assert.equal(archive.lock.serialize(), lock.serialize());
  assert.deepEqual(archive.schema, imported.schema.provenance);
  assert.deepEqual(archive.read(), bytes);
  assert.deepEqual(archive.readManifest(), manifest);
  archive.read().fill(0);
  archive.readManifest()?.fill(0);
  assert.deepEqual(archive.read(), bytes);
  assert.deepEqual(archive.readManifest(), manifest);
  assert.ok(Object.isFrozen(files) && files.every(Object.isFrozen));
  await archive.lock.verify(archive.read(), archive.readManifest());
  const replay = await compileChartFiles(root);
  const snapshot = (file: ChartFile) =>
    'read' in file
      ? {
          path: file.path,
          bytes: file.read(),
          manifest: file.readManifest(),
          digest: file.digest,
          lock: file.lock.serialize(),
          schema: file.schema,
        }
      : { path: file.path, bytes: Buffer.from(file.content, 'utf8') };
  assert.deepEqual(replay.map(snapshot), files.map(snapshot));
});

test('rejects mixed name and alias collisions and forged imported dependencies', async (t) => {
  const { imported } = await fixture(t);
  const native = chart([], {}, 'worker');
  assert.throws(
    () => chart([{ chart: native }, { chart: imported, alias: 'remote' }]),
    TimonelError,
  );
  assert.throws(
    () =>
      chart([
        { chart: imported, alias: 'same' },
        { chart: imported, alias: 'same' },
      ]),
    TimonelError,
  );
  const forged = Object.create(ImportedChart.prototype);
  assert.equal(ImportedChart.is(forged), false);
  assert.throws(
    () =>
      Reflect.construct(ChartDefinition, [
        {
          kind: 'umbrella',
          metadata: { name: 'fleet', version: '1.0.0' },
          dependencies: [{ chart: forged }],
        },
      ]),
    TimonelError,
  );
  await assert.rejects(
    composeMixedChart(chart([{ chart: imported }]), () => [
      { path: 'templates/a', content: 'one' },
      { path: 'templates/a/b.yaml', content: 'two' },
    ]),
    code('CHART_FILE_COLLISION'),
  );
});

test('blocks unknown values, invalid types, globals and ancestor overrides', async (t) => {
  const { imported } = await fixture(t);
  for (const values of [
    { worker: { count: -1 } },
    { worker: { enabled: 'yes' } },
    { worker: { unknown: true } },
    { worker: null },
    { global: { region: 'eu' } },
  ]) {
    await assert.rejects(
      compileChartFiles(chart([{ chart: imported }], values)),
      code('CHART_IMPORTED_VALUES_BLOCKED'),
    );
  }
  const nested = chart([{ chart: imported }], {}, 'platform');
  await assert.rejects(
    compileChartFiles(chart([{ chart: nested }], { platform: { worker: { count: 2 } } })),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
  await assert.rejects(
    compileChartFiles(chart([{ chart: imported, importValues: ['defaults'] }])),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
});

test('allows opaque unconfigured unknown schemas but requires supplemental contracts to configure them', async (t) => {
  const { imported } = await fixture(t, {
    type: 'object',
    properties: { feature: true },
    additionalProperties: false,
  });
  const values = { worker: { feature: true } };
  await compileChartFiles(chart([{ chart: imported }]));
  await assert.rejects(
    compileChartFiles(chart([{ chart: imported }], values)),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
  const view = imported.withContracts([
    SupplementalContract.read('/properties/feature', Buffer.from('{"type":"boolean"}')),
  ]);
  const files = await compileChartFiles(chart([{ chart: view }], values));
  const archive = files.find((file) => 'read' in file);
  assert.ok(archive && 'read' in archive);
  assert.deepEqual(archive.schema, view.schema.provenance);
  assert.equal(archive.lock.serialize(), imported.lock.serialize());
});

test('rejects excessively deep native ancestry before assembling external archives', async (t) => {
  const { imported } = await fixture(t);
  let root = chart([{ chart: imported }], {}, 'depth-0');
  for (let index = 1; index <= 128; index++) {
    root = chart([{ chart: root }], {}, 'depth-' + index);
  }
  await assert.rejects(compileChartFiles(root), code('INVALID_INPUT'));
});

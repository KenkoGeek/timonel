import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { parse } from 'yaml';
import {
  CapabilityProfile,
  buildArtifact,
  ChartCache,
  ChartDefinition,
  ChartLock,
  ImportedChart,
  ResolvedChartSource,
  SupplementalContract,
  TimonelError,
  ValueSchema,
  compileChartDefinitions,
  compileChartFiles,
  importChart,
  type ChartDependency,
  type ChartFile,
  type ChartValues,
  type DiagnosticCode,
} from 'timonel';
import { canonicalJson, digestCanonical, sha256 } from '../../dist/compiler/digest.js';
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
  return { imported, bytes, manifest, lock, cacheRoot: root };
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

test('blocks unknown values, invalid types and unsupported inherited configuration', async (t) => {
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
  await compileChartFiles(chart([{ chart: nested }], { platform: { worker: { count: 2 } } }));
  await assert.rejects(
    compileChartFiles(chart([{ chart: nested }], { platform: { worker: { count: -2 } } })),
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

test('merges environment overlays without mutating native defaults or imported bytes', async (t) => {
  const { imported, bytes, manifest, lock } = await fixture(t, {
    ...schema,
    properties: {
      ...schema.properties,
      global: {
        type: 'object',
        properties: { region: { type: 'string' }, team: { type: 'string' } },
        additionalProperties: false,
      },
    },
  });
  const native = chart(
    [
      { chart: imported, alias: 'primary' },
      { chart: imported, alias: 'secondary' },
    ],
    {
      primary: { count: 1, enabled: true },
      secondary: { enabled: false },
      global: { team: 'ops' },
    },
    'platform',
  );
  const root = chart(
    [
      { chart: native, alias: 'eu' },
      { chart: native, alias: 'us' },
    ],
    {
      eu: { primary: { count: 3 } },
      global: { region: 'old' },
      labels: { a: 'keep' },
      queue: [1, 2],
    },
  );
  const overlay = {
    eu: { primary: { count: 0, enabled: false } },
    us: { secondary: { enabled: true } },
    global: { region: 'eu-west' },
    labels: { b: 'new' },
    queue: [],
  };
  const files = await compileChartFiles(root, overlay);
  const values = files.find((file) => file.path === 'values.yaml');
  assert.ok(values && 'content' in values);
  assert.deepEqual(parse(values.content), {
    eu: { primary: { count: 0, enabled: false } },
    us: { secondary: { enabled: true } },
    global: { region: 'eu-west' },
    labels: { a: 'keep', b: 'new' },
    queue: [],
  });
  const nested = files.find((file) => file.path === 'charts/platform/values.yaml');
  assert.ok(nested && 'content' in nested);
  assert.deepEqual(parse(nested.content), native.values);
  assert.deepEqual(root.values.global, { region: 'old' });
  assert.deepEqual(root.values.eu, { primary: { count: 3 } });
  const archive = files.find((file) => 'read' in file);
  assert.ok(archive && 'read' in archive);
  assert.deepEqual(archive.read(), bytes);
  assert.deepEqual(archive.readManifest(), manifest);
  assert.equal(archive.lock.serialize(), lock.serialize());
  const snapshot = (file: ChartFile) =>
    'read' in file
      ? {
          path: file.path,
          bytes: file.read(),
          manifest: file.readManifest(),
          lock: file.lock.serialize(),
          schema: file.schema,
        }
      : file;
  assert.deepEqual((await compileChartFiles(root, overlay)).map(snapshot), files.map(snapshot));
  for (const invalid of [
    { us: { secondary: { enabled: 'yes' } } },
    { eu: { primary: { count: -1 } } },
    { eu: { primary: null } },
    { global: { region: 123 } },
    { global: { team: { nested: true } } },
    { global: { unknown: true } },
  ]) {
    await assert.rejects(compileChartFiles(root, invalid), code('CHART_IMPORTED_VALUES_BLOCKED'));
  }
});

test('validates merged root and native alias inputs against an explicit schema without a synchronous bypass', async () => {
  const valuesSchema = ValueSchema.read(
    Buffer.from(
      JSON.stringify({
        type: 'object',
        required: ['count'],
        properties: { count: { type: 'integer', minimum: 0 } },
        additionalProperties: false,
      }),
    ),
  );
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'schema-root', version: '1.0.0' },
    values: { count: 1 },
    valuesSchema,
  });
  assert.equal(root.valuesSchema, valuesSchema);
  assert.equal((await root.validate()).valid, true);
  assert.equal((await root.validate({ count: -1 })).valid, false);
  assert.equal((await root.validate()).provenance, valuesSchema.provenance);
  const files = await compileChartFiles(root, { count: 0 });
  const values = files.find((file) => file.path === 'values.yaml');
  assert.ok(values && 'content' in values);
  assert.deepEqual(parse(values.content), { count: 0 });
  for (const invalid of [{ count: -1 }, { count: '0' }, { extra: true }]) {
    await assert.rejects(compileChartFiles(root, invalid), code('CHART_NATIVE_VALUES_BLOCKED'));
    let emitted = false;
    await assert.rejects(
      composeMixedChart(
        root,
        () => {
          emitted = true;
          return [];
        },
        invalid,
      ),
      code('CHART_NATIVE_VALUES_BLOCKED'),
    );
    assert.equal(emitted, false);
  }
  assert.throws(() => compileChartDefinitions(root), code('CHART_SCHEMA_VALIDATION_REQUIRED'));
  const parent = chart([
    { chart: root, alias: 'primary' },
    { chart: root, alias: 'secondary' },
  ]);
  await compileChartFiles(parent, { primary: { count: 0 }, secondary: { count: 2 } });
  await assert.rejects(
    compileChartFiles(parent, { secondary: { count: -1 } }),
    code('CHART_NATIVE_VALUES_BLOCKED'),
  );
  assert.throws(() => compileChartDefinitions(parent), code('CHART_SCHEMA_VALIDATION_REQUIRED'));
  assert.throws(() => chart([]).validate(), code('VALUE_SCHEMA_UNKNOWN'));
  assert.throws(
    () =>
      new ChartDefinition({
        kind: 'application',
        metadata: { name: 'missing-schema', version: '1.0.0' },
        valuesSchema: ValueSchema.read(),
      }),
    code('VALUE_SCHEMA_INVALID'),
  );
  const incomplete = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'unknown-schema', version: '1.0.0' },
    valuesSchema: ValueSchema.read(Buffer.from('{"type":"object","properties":{"opaque":true}}')),
    values: { opaque: 'unknown' },
  });
  await assert.rejects(compileChartFiles(incomplete), code('CHART_NATIVE_VALUES_BLOCKED'));
  class Override extends ChartDefinition {
    override validate() {
      return root.validate();
    }
  }
  const subclass = new Override({
    kind: 'application',
    metadata: { name: 'override', version: '1.0.0' },
    values: { count: -1 },
    valuesSchema,
  });
  await assert.rejects(compileChartFiles(subclass), code('CHART_NATIVE_VALUES_BLOCKED'));
});

test('validates inherited globals using parent precedence and preserves child-only nested keys', async (t) => {
  const { imported } = await fixture(t, {
    ...schema,
    properties: {
      ...schema.properties,
      global: {
        type: 'object',
        additionalProperties: false,
        required: ['team', 'labels'],
        properties: {
          team: { type: 'string', const: 'parent' },
          labels: {
            type: 'object',
            additionalProperties: false,
            required: ['region', 'local'],
            properties: {
              region: { type: 'string', const: 'eu' },
              local: { type: 'string', const: 'keep' },
            },
          },
        },
      },
    },
  });
  const nested = chart(
    [{ chart: imported, alias: 'primary' }],
    {
      primary: { global: { team: 'child', labels: { region: 'child', local: 'keep' } } },
    },
    'platform',
  );
  const root = chart([{ chart: nested }], { global: { team: 'parent', labels: { region: 'eu' } } });
  await compileChartFiles(root);
  await assert.rejects(
    compileChartFiles(root, { global: { team: 'wrong' } }),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
  await assert.rejects(
    compileChartFiles(root, { global: { labels: 'conflict' } }),
    code('CHART_IMPORTED_VALUES_BLOCKED'),
  );
});

test('binds imported archive placements, OCI manifests and supplemental provenance independently', async (t) => {
  const { imported, bytes, manifest, lock, cacheRoot } = await fixture(t, {
    type: 'object',
    properties: { feature: true },
    additionalProperties: false,
  });
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const tree = (dependency: ImportedChart) =>
    chart([
      {
        chart: chart(
          [
            { chart: dependency, alias: 'primary' },
            { chart: dependency, alias: 'secondary' },
          ],
          {},
          'left',
        ),
      },
      { chart: chart([{ chart: dependency }], {}, 'right') },
    ]);
  const root = tree(imported);
  const original = await buildArtifact(root, { capabilities });
  const replay = await buildArtifact(root, { capabilities });
  assert.equal(original.manifestJson, replay.manifestJson);
  const paths = ['charts/left/charts/worker-1.2.3.tgz', 'charts/right/charts/worker-1.2.3.tgz'];
  assert.deepEqual(
    original.manifest.locks.map((entry) => entry.path),
    paths,
  );
  assert.equal(
    original.manifest.lockDigest,
    digestCanonical(paths.map((path) => ({ path, digest: lock.digest }))),
  );
  for (const entry of original.manifest.locks) {
    assert.equal(entry.digest, lock.digest);
    assert.equal(entry.manifestDigest, sha256(manifest));
    assert.equal(
      entry.schemaProvenanceDigest,
      digestCanonical({
        kind: imported.schema.provenance.kind,
        digest: imported.schema.provenance.digest ?? '',
      }),
    );
    assert.deepEqual(
      original.manifest.files.find((file) => file.path === entry.path),
      { path: entry.path, digest: sha256(bytes), size: bytes.byteLength },
    );
  }
  const view = imported.withContracts([
    SupplementalContract.read('/properties/feature', Buffer.from('{"type":"boolean"}')),
  ]);
  const supplemental = await buildArtifact(tree(view), { capabilities });
  assert.equal(supplemental.manifest.chartDigest, original.manifest.chartDigest);
  assert.equal(supplemental.manifest.lockDigest, original.manifest.lockDigest);
  assert.notEqual(supplemental.manifest.digest, original.manifest.digest);
  assert.notEqual(
    supplemental.manifest.locks[0]?.schemaProvenanceDigest,
    original.manifest.locks[0]?.schemaProvenanceDigest,
  );
  const alternativeSource = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/other/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest: sha256(bytes), manifestDigest: sha256(manifest) }],
  );
  const alternativeLock = await ChartLock.create(alternativeSource, bytes, manifest);
  await new ChartCache(cacheRoot).put(alternativeLock, bytes, manifest);
  const alternative = await importChart(
    { kind: 'cached', lockDigest: alternativeLock.digest },
    { cacheRoot },
  );
  const repinned = await buildArtifact(tree(alternative), { capabilities });
  assert.equal(repinned.manifest.chartDigest, original.manifest.chartDigest);
  assert.notEqual(repinned.manifest.lockDigest, original.manifest.lockDigest);
  assert.notEqual(repinned.manifest.digest, original.manifest.digest);
  assert.equal(original.manifestJson, canonicalJson(original.manifest));
  for (const entry of original.manifest.files) assert.ok(Object.isFrozen(entry));
  for (const entry of original.manifest.locks) assert.ok(Object.isFrozen(entry));
});

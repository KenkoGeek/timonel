import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { ChartLock, ResolvedChartSource, TimonelError, type DiagnosticCode } from 'timonel';
import { canonicalJson, digestCanonical, sha256 } from '../../dist/compiler/digest.js';
import { tarBytes } from '../fixtures/importer/archive.ts';

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

async function packageChart(
  name: string,
  declarations = '',
  children: readonly { name: string; content: Uint8Array | string }[] = [],
) {
  return gzipSync(
    await tarBytes([
      {
        name: name + '/Chart.yaml',
        content: 'apiVersion: v2\nname: ' + name + '\nversion: 1.2.3\n' + declarations,
      },
      ...children.map((child) => ({ name: name + '/' + child.name, content: child.content })),
    ]),
  );
}
function source(name: string, bytes: Uint8Array) {
  return ResolvedChartSource.resolve({ kind: 'local', path: 'charts/' + name + '.tgz' }, [
    { name, version: '1.2.3', digest: sha256(bytes) },
  ]);
}
const dependency = 'dependencies:\n  - name: worker\n    version: "^1.0.0"\n';

test('locks aliases, nested packages, unpacked children and disabled dependencies', async () => {
  const leaf = await packageChart('leaf');
  const worker = await packageChart(
    'worker',
    'dependencies:\n  - name: leaf\n    version: 1.2.3\n',
    [{ name: 'charts/leaf.tgz', content: leaf }],
  );
  const root = await packageChart(
    'fleet',
    dependency +
      '    alias: primary\n    condition: primary.enabled\n  - name: worker\n    version: 1.2.3\n    alias: secondary\n',
    [
      { name: 'charts/worker.tgz', content: worker },
      { name: 'charts/extra/Chart.yaml', content: 'apiVersion: v2\nname: extra\nversion: 1.0.0\n' },
      { name: 'charts/extra/values.yaml', content: 'enabled: false\n' },
    ],
  );
  const lock = await ChartLock.create(source('fleet', root), root);
  assert.deepEqual(
    lock.dependencies.map((item) => item.path),
    ['extra', 'primary', 'primary/leaf', 'secondary', 'secondary/leaf'],
  );
  assert.equal(lock.dependencies[1]?.digest, sha256(worker));
  assert.equal(lock.dependencies[2]?.digest, sha256(leaf));
  assert.equal(lock.dependencies[0]?.format, 'directory');
  assert.equal(
    lock.dependencies[0]?.digest,
    digestCanonical([
      { path: 'Chart.yaml', digest: sha256('apiVersion: v2\nname: extra\nversion: 1.0.0\n') },
      { path: 'values.yaml', digest: sha256('enabled: false\n') },
    ]),
  );
  assert.equal(ChartLock.parse(lock.serialize()).serialize(), lock.serialize());
  await ChartLock.parse(lock.serialize()).verify(root);
  assert.ok(
    Object.isFrozen(lock) &&
      Object.isFrozen(lock.dependencies) &&
      lock.dependencies.every(Object.isFrozen),
  );
  assert.equal((await ChartLock.create(source('fleet', root), root)).serialize(), lock.serialize());
});

test('rejects missing, incompatible and ambiguous dependencies', async () => {
  const worker = await packageChart('worker');
  const other = await packageChart('worker', 'description: different\n');
  const cases = [
    { bytes: await packageChart('fleet', dependency), expected: 'CHART_DEPENDENCY_MISSING' },
    {
      bytes: await packageChart('fleet', dependency.replace('^1.0.0', '2.0.0'), [
        { name: 'charts/worker.tgz', content: worker },
      ]),
      expected: 'CHART_DEPENDENCY_MISSING',
    },
    {
      bytes: await packageChart('fleet', dependency, [
        { name: 'charts/worker.tgz', content: worker },
        { name: 'charts/other.tgz', content: other },
      ]),
      expected: 'CHART_DEPENDENCY_AMBIGUOUS',
    },
    {
      bytes: await packageChart('fleet', dependency + '  - name: worker\n    version: 1.2.3\n', [
        { name: 'charts/worker.tgz', content: worker },
      ]),
      expected: 'CHART_DEPENDENCY_AMBIGUOUS',
    },
  ] as const;
  for (const item of cases)
    await assert.rejects(
      ChartLock.create(source('fleet', item.bytes), item.bytes),
      code(item.expected),
    );
});

test('rejects repeated ancestor chart identities', async () => {
  const child = await packageChart('fleet');
  const root = await packageChart('fleet', '', [{ name: 'charts/fleet.tgz', content: child }]);
  await assert.rejects(
    ChartLock.create(source('fleet', root), root),
    code('CHART_DEPENDENCY_CYCLE'),
  );
});

test('rejects altered root bytes and forged or noncanonical lock documents', async () => {
  const worker = await packageChart('worker');
  const root = await packageChart('fleet', dependency, [
    { name: 'charts/worker.tgz', content: worker },
  ]);
  const lock = await ChartLock.create(source('fleet', root), root);
  await assert.rejects(lock.verify(worker), code('CHART_SOURCE_DIGEST_MISMATCH'));
  for (const text of [
    lock.serialize() + '\n',
    lock.serialize().replace('"schemaVersion":1', '"schemaVersion":2'),
    lock.serialize().replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'),
    lock.serialize().replace('"schemaVersion":1', '"schemaVersion":1,"password":"secret"'),
  ]) {
    assert.throws(() => ChartLock.parse(text), code('CHART_LOCK_INVALID'));
  }
  const payload = {
    schemaVersion: 1,
    source: { kind: 'local', path: 'charts/fleet.tgz', version: '1.2.3', digest: sha256(root) },
    name: 'fleet',
    dependencies: [],
  };
  const incomplete = ChartLock.parse(
    canonicalJson({ ...payload, digest: digestCanonical(payload) }),
  );
  await assert.rejects(incomplete.verify(root), code('CHART_LOCK_MISMATCH'));
});

test('verifies independent OCI manifest and archive digests', async () => {
  const bytes = await packageChart('worker');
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
          digest: sha256(bytes),
          size: bytes.length,
        },
      ],
    }),
  );
  const pinned = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest: sha256(bytes), manifestDigest: sha256(manifest) }],
  );
  const lock = await ChartLock.create(pinned, bytes, manifest);
  await ChartLock.parse(lock.serialize()).verify(bytes, manifest);
  await assert.rejects(lock.verify(bytes, Buffer.from('{}')), code('CHART_SOURCE_DIGEST_MISMATCH'));
});

test('directory digests cover nested provenance files and unusual portable directory names round-trip', async () => {
  const metadata = 'apiVersion: v2\nname: worker\nversion: 1.2.3\n';
  const signature = 'opaque upstream provenance';
  const bytes = await packageChart('fleet', dependency, [
    { name: 'charts/+worker/Chart.yaml', content: metadata },
    { name: 'charts/+worker/charts/child.tgz.prov', content: signature },
  ]);
  const lock = await ChartLock.create(source('fleet', bytes), bytes);
  assert.equal(lock.dependencies[0]?.location, 'charts/+worker');
  assert.equal(
    lock.dependencies[0]?.digest,
    digestCanonical([
      { path: 'Chart.yaml', digest: sha256(metadata) },
      { path: 'charts/child.tgz.prov', digest: sha256(signature) },
    ]),
  );
  await ChartLock.parse(lock.serialize()).verify(bytes);
});

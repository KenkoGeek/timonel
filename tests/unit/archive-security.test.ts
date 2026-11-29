import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { TimonelError, type DiagnosticCode } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { ARCHIVE_LIMITS, readChartArchive } from '../../dist/importer/archive.js';
import { AcquiredChart, verifyOciManifest } from '../../dist/integrations/helm/acquire.js';
import { ResolvedChartSource } from 'timonel';
import { chartArchive, chartMetadata, tarBytes } from '../fixtures/importer/archive.ts';

function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}
function read(bytes: Uint8Array) {
  return readChartArchive(bytes, sha256(bytes));
}

test('preserves opaque template and asset bytes with defensive snapshots', async () => {
  const content = Buffer.from([0, 255, 1, 2]);
  const bytes = await chartArchive([
    { name: 'worker/templates/probe.yaml', content: '{{ .Values.name }}\n' },
    { name: 'worker/files/data.bin', content },
  ]);
  const result = await read(bytes);
  assert.equal(result.name, 'worker');
  assert.equal(result.version, '1.2.3');
  assert.deepEqual(
    result.files.map((file) => file.path),
    ['Chart.yaml', 'files/data.bin', 'templates/probe.yaml'],
  );
  const asset = result.files.find((file) => file.path === 'files/data.bin');
  assert.ok(asset);
  assert.deepEqual(asset.read(), content);
  asset.read().fill(0);
  assert.deepEqual(asset.read(), content);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.files));
  await assert.rejects(
    readChartArchive(bytes, sha256('different')),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
});

test('rejects traversal, absolute paths, Windows aliases, multiple roots and case collisions', async () => {
  for (const name of [
    'worker/../outside',
    '/worker/file',
    'worker/../../outside',
    'worker/a\\b',
    'worker/C:/file',
    'worker/CON.txt',
    'worker/a.',
    'worker/a ',
    'worker/a//b',
    'worker/./a',
    'other/a',
    'worker/CHART.YAML',
  ]) {
    await assert.rejects(
      read(await chartArchive([{ name, content: 'x' }])),
      code('CHART_ARCHIVE_UNSAFE'),
      name,
    );
  }
  for (const names of [
    ['worker/a', 'worker/a'],
    ['worker/a', 'worker/a/b'],
    ['worker/a/b', 'worker/a'],
  ]) {
    await assert.rejects(
      read(await chartArchive(names.map((name) => ({ name, content: 'x' })))),
      code('CHART_ARCHIVE_UNSAFE'),
    );
  }
});

test('rejects symbolic links, hardlinks, special files and PAX extensions', async () => {
  for (const type of [
    'symlink',
    'link',
    'fifo',
    'block-device',
    'character-device',
    'contiguous-file',
  ] as const) {
    await assert.rejects(
      read(await chartArchive([{ name: 'worker/unsafe', type, linkname: '../../outside' }])),
      code('CHART_ARCHIVE_UNSAFE'),
      type,
    );
  }
  await assert.rejects(
    read(await chartArchive([{ name: 'worker/' + 'a'.repeat(160), content: 'x' }])),
    code('CHART_ARCHIVE_UNSAFE'),
  );
});

test('rejects malformed gzip, truncated TAR, nonzero padding, and appended archive records', async () => {
  const good = await chartArchive();
  const raw = gunzipSync(good);
  await assert.rejects(read(good.subarray(0, good.length - 4)), code('CHART_ARCHIVE_UNSAFE'));
  await assert.rejects(
    read(gzipSync(raw.subarray(0, raw.length - 512))),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  const badChecksum = Buffer.from(raw);
  badChecksum[0] = 88;
  await assert.rejects(read(gzipSync(badChecksum)), code('CHART_ARCHIVE_UNSAFE'));
  const badPadding = Buffer.from(raw);
  badPadding[512 + Buffer.byteLength(chartMetadata)] = 1;
  await assert.rejects(read(gzipSync(badPadding)), code('CHART_ARCHIVE_UNSAFE'));
  await assert.rejects(read(gzipSync(Buffer.concat([raw, raw]))), code('CHART_ARCHIVE_UNSAFE'));
});

test('rejects missing, duplicate, ambiguous or mismatched chart metadata', async () => {
  for (const entries of [
    [{ name: 'worker/values.yaml', content: '{}' }],
    [{ name: 'worker/Chart.yaml', content: chartMetadata.replace('name: worker', 'name: other') }],
    [{ name: 'worker/Chart.yaml', content: chartMetadata + 'name: other\n' }],
    [{ name: 'worker/Chart.yaml', content: chartMetadata + '---\nname: other\n' }],
  ]) {
    await assert.rejects(read(gzipSync(await tarBytes(entries))), code('CHART_ARCHIVE_UNSAFE'));
  }
});

test('enforces compressed, expanded, individual file and metadata limits', async () => {
  const large = Buffer.alloc(ARCHIVE_LIMITS.compressedBytes + 1);
  await assert.rejects(readChartArchive(large, sha256(large)), code('CHART_ARCHIVE_LIMIT'));
  const bomb = gzipSync(Buffer.alloc(ARCHIVE_LIMITS.expandedBytes + 1));
  assert.ok(bomb.length < ARCHIVE_LIMITS.compressedBytes);
  await assert.rejects(read(bomb), code('CHART_ARCHIVE_LIMIT'));
  const raw = gunzipSync(await chartArchive());
  // Declared oversized file must fail before allocating or reading its body.
  raw.write((ARCHIVE_LIMITS.fileBytes + 1).toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  await assert.rejects(read(gzipSync(raw)), code('CHART_ARCHIVE_LIMIT'));
  const metadata = chartMetadata + '#' + 'x'.repeat(ARCHIVE_LIMITS.metadataBytes);
  await assert.rejects(
    read(gzipSync(await tarBytes([{ name: 'worker/Chart.yaml', content: metadata }]))),
    code('CHART_ARCHIVE_LIMIT'),
  );
});

test('enforces shared nested archive depth and rejects malicious packaged dependencies', async () => {
  const bad = await chartArchive([{ name: 'worker/../outside', content: 'x' }]);
  await assert.rejects(
    read(await chartArchive([{ name: 'worker/charts/bad.tgz', content: bad }])),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  let nested = await chartArchive();
  for (let i = 0; i <= ARCHIVE_LIMITS.nestedDepth; i++) {
    nested = await chartArchive([{ name: 'worker/charts/worker.tgz', content: nested }]);
  }
  await assert.rejects(read(nested), code('CHART_ARCHIVE_LIMIT'));
});

test('verifies OCI manifest relationship and rejects mismatched descriptors', async () => {
  const bytes = await chartArchive();
  const digest = sha256(bytes);
  const make = (layer: object) =>
    Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        config: {
          mediaType: 'application/vnd.cncf.helm.config.v1+json',
          digest: sha256('{}'),
          size: 2,
        },
        layers: [layer],
      }),
    );
  const layer = {
    mediaType: 'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
    digest,
    size: bytes.length,
  };
  const resolve = (manifest: Buffer) =>
    ResolvedChartSource.resolve(
      {
        kind: 'oci',
        reference: 'oci://registry.example.invalid/team/worker',
        version: '1.2.3',
        manifestDigest: sha256(manifest),
      },
      [{ name: 'worker', version: '1.2.3', digest, manifestDigest: sha256(manifest) }],
    );
  const valid = make(layer);
  assert.equal(verifyOciManifest(resolve(valid), valid), bytes.length);
  const accepted = await AcquiredChart.verify(resolve(valid), bytes, valid);
  assert.deepEqual(accepted.readArchive(), bytes);
  for (const bad of [
    make({ ...layer, digest: sha256('wrong') }),
    make({ ...layer, urls: ['https://other.example.invalid'] }),
    make({ ...layer, size: ARCHIVE_LIMITS.compressedBytes + 1 }),
  ]) {
    assert.throws(() => verifyOciManifest(resolve(bad), bad), code('CHART_ACQUISITION_FAILED'));
  }
});

test('admission snapshots caller bytes before asynchronous TAR parsing', async () => {
  const bytes = await chartArchive();
  const original = Buffer.from(bytes);
  const source = ResolvedChartSource.resolve({ kind: 'local', path: 'worker.tgz' }, [
    { name: 'worker', version: '1.2.3', digest: sha256(bytes) },
  ]);
  const pending = AcquiredChart.verify(source, bytes);
  bytes.fill(0);
  const result = await pending;
  assert.deepEqual(result.readArchive(), original);
});

test('OCI admission rejects a valid manifest pin with an unrelated layer', async () => {
  const bytes = await chartArchive();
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
          digest: sha256('other'),
          size: bytes.length,
        },
      ],
    }),
  );
  const source = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest: sha256(bytes), manifestDigest: sha256(manifest) }],
  );
  await assert.rejects(
    AcquiredChart.verify(source, bytes, manifest),
    code('CHART_ACQUISITION_FAILED'),
  );
});

test('multiple archives consume the same caller-owned admission budget', async () => {
  const bytes = await chartArchive();
  const budget = { expandedBytes: gunzipSync(bytes).length, entries: 0 };
  await readChartArchive(bytes, sha256(bytes), budget);
  await assert.rejects(readChartArchive(bytes, sha256(bytes), budget), code('CHART_ARCHIVE_LIMIT'));
});

test('accounts for every sibling dependency under exact shared byte and entry budgets', async () => {
  const child = await chartArchive([{ name: 'worker/values.yaml', content: '{}' }]);
  const parent = await chartArchive([
    { name: 'worker/charts/a.tgz', content: child },
    { name: 'worker/charts/b.tgz', content: child },
  ]);
  const expanded = gunzipSync(parent).length + 2 * gunzipSync(child).length;
  const entries = 3 + 2 * 2;
  const exactBudget = { expandedBytes: expanded, entries: ARCHIVE_LIMITS.entries - entries };
  const admitted = await readChartArchive(parent, sha256(parent), exactBudget);
  assert.equal(admitted.packages.length, 2);
  assert.deepEqual(exactBudget, { expandedBytes: 0, entries: ARCHIVE_LIMITS.entries });
  await assert.rejects(
    readChartArchive(parent, sha256(parent), { expandedBytes: expanded - 1, entries: 0 }),
    code('CHART_ARCHIVE_LIMIT'),
  );
  await assert.rejects(
    readChartArchive(parent, sha256(parent), {
      expandedBytes: expanded,
      entries: ARCHIVE_LIMITS.entries - entries + 1,
    }),
    code('CHART_ARCHIVE_LIMIT'),
  );
});

test('rejects case aliases across implicit parent directories and duplicate explicit directories', async () => {
  const cases = [
    [
      { name: 'worker/Files/a', content: 'x' },
      { name: 'worker/files/b', content: 'y' },
    ],
    [
      { name: 'worker/files/', type: 'directory' },
      { name: 'worker/files/', type: 'directory' },
    ],
    [
      { name: 'worker/files', content: 'x' },
      { name: 'worker/files/', type: 'directory' },
    ],
  ] as const;
  for (const entries of cases) {
    await assert.rejects(read(await chartArchive(entries)), code('CHART_ARCHIVE_UNSAFE'));
  }
  const good = await chartArchive([
    { name: 'worker/files/a', content: 'x' },
    { name: 'worker/files/', type: 'directory' },
    { name: 'worker/files/b', content: 'y' },
  ]);
  assert.deepEqual(
    (await read(good)).files.map((file) => file.path),
    ['Chart.yaml', 'files/a', 'files/b'],
  );
});

test('rejects a nested linked archive inside an unpacked dependency', async () => {
  const child = await chartArchive([
    { name: 'worker/templates/linked.yaml', type: 'symlink', linkname: '../values.yaml' },
  ]);
  const parent = await chartArchive([
    {
      name: 'worker/charts/nested/Chart.yaml',
      content: chartMetadata.replace('name: worker', 'name: nested'),
    },
    { name: 'worker/charts/nested/charts/worker.tgz', content: child },
  ]);
  await assert.rejects(read(parent), code('CHART_ARCHIVE_UNSAFE'));
});

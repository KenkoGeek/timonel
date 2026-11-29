import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildArtifact, CapabilityProfile, ChartDefinition, TimonelError } from 'timonel';
import { canonicalJson, digestCanonical } from '../../dist/compiler/digest.js';

const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });

function nativeChart() {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    values: { name: 'example', count: 1 },
  });
}

test('emits canonical immutable manifest for native charts with no imported locks', async () => {
  const root = nativeChart();
  const overlay = { count: 2, name: '\u2603' };
  const a = await buildArtifact(root, { capabilities, overlay });
  const b = await buildArtifact(root, { capabilities, overlay: { name: '\u2603', count: 2 } });
  assert.equal(a.manifestJson, b.manifestJson);
  assert.equal(a.manifest.schemaVersion, 1);
  assert.equal(a.manifest.chartPath, 'chart');
  assert.deepEqual(a.manifest.locks, []);
  assert.equal(a.manifest.lockDigest, digestCanonical([]));
  assert.equal(a.manifest.capabilityFingerprint, capabilities.fingerprint);
  assert.deepEqual(a.manifest.capabilities, { kubeVersion: 'v1.35.0', apiVersions: [] });
  assert.equal(a.manifest.toolVersions.node, process.versions.node);
  const metadata: unknown = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  assert.ok(
    typeof metadata === 'object' &&
      metadata !== null &&
      'version' in metadata &&
      'devDependencies' in metadata,
  );
  assert.equal(a.manifest.toolVersions.compiler, metadata.version);
  const dev = metadata.devDependencies;
  assert.ok(typeof dev === 'object' && dev !== null && 'typescript' in dev);
  assert.equal(a.manifest.toolVersions.typescriptDeclared, dev.typescript);
  assert.equal(a.manifest.toolVersions.helm, capabilities.helmVersion);
  assert.equal(a.manifest.toolVersions.helmCommit, capabilities.helmCommit);
  assert.deepEqual(
    a.manifest.files.map((entry) => entry.path),
    ['Chart.yaml', 'values.yaml'],
  );
  for (const file of a.files) {
    assert.ok('content' in file);
    const content = Buffer.from(file.content, 'utf8');
    assert.deepEqual(
      a.manifest.files.find((entry) => entry.path === file.path),
      {
        path: file.path,
        size: content.byteLength,
        digest: 'sha256:' + createHash('sha256').update(content).digest('hex'),
      },
    );
  }
  assert.equal(a.manifest.chartDigest, digestCanonical(a.manifest.files));
  const { digest, ...payload } = a.manifest;
  assert.equal(digest, digestCanonical(payload));
  assert.equal(a.manifestJson, canonicalJson(a.manifest));
  assert.ok(!a.manifestJson.includes('\n'));
  assert.ok(!a.manifestJson.includes('\u2603'));
  assert.ok(
    [
      a,
      a.manifest,
      a.manifest.files,
      a.manifest.locks,
      a.manifest.toolVersions,
      a.manifest.capabilities,
      a.manifest.capabilities.apiVersions,
    ].every(Object.isFrozen),
  );
  assert.ok(a.manifest.files.every(Object.isFrozen));
  assert.equal(Reflect.set(a.manifest, 'chartDigest', 'forged'), false);
  assert.equal(Reflect.set(a.manifest.files[0] ?? {}, 'size', 0), false);
});

test('separates output bytes from capability provenance and snapshots overlays', async () => {
  const root = nativeChart();
  const overlay = { count: 2 };
  const pending = buildArtifact(root, { capabilities, overlay });
  overlay.count = 99;
  const a = await pending;
  const b = await buildArtifact(root, { capabilities, overlay: { count: 2 } });
  assert.equal(a.manifestJson, b.manifestJson);
  const other = await buildArtifact(root, {
    capabilities: new CapabilityProfile({ kubeVersion: '1.36.0' }),
    overlay: { count: 2 },
  });
  assert.equal(a.manifest.chartDigest, other.manifest.chartDigest);
  assert.equal(a.manifest.lockDigest, other.manifest.lockDigest);
  assert.notEqual(a.manifest.digest, other.manifest.digest);
  const changed = await buildArtifact(root, { capabilities, overlay: { count: 3 } });
  assert.notEqual(a.manifest.chartDigest, changed.manifest.chartDigest);
  assert.notEqual(a.manifest.digest, changed.manifest.digest);
  assert.equal(a.manifest.lockDigest, changed.manifest.lockDigest);
});

test('rejects forged profiles and artifact-shaped authoring inputs', async () => {
  const forged = Object.create(CapabilityProfile.prototype);
  await assert.rejects(buildArtifact(nativeChart(), { capabilities: forged }), TimonelError);
  const artifact = await buildArtifact(nativeChart(), { capabilities });
  await assert.rejects(buildArtifact(Object.create(artifact), { capabilities }), TimonelError);
});

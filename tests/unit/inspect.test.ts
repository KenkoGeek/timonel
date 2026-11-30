import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CapabilityProfile,
  ChartDefinition,
  inspectArtifact,
  rigChart,
  TimonelError,
  type InspectOptions,
} from 'timonel';
import { admitArtifact } from '../../dist/compiler/artifact-admission.js';
import { assertOfflineSchema } from '../../dist/integrations/helm/offline-schema.js';
import { sha256 } from '../../dist/compiler/digest.js';

const options: InspectOptions = {
  project: '/tmp',
  artifact: 'artifacts/example',
  digest: sha256('example'),
  helmExecutable: '/missing/helm',
  release: 'example',
  namespace: 'default',
};

test('rejects malformed inspection options before admission or engine execution', async () => {
  for (const release of ['--debug', 'bad;command', 'bad\n', 'A', 'a'.repeat(54)]) {
    await assert.rejects(
      inspectArtifact({ ...options, release }),
      (e: unknown) => e instanceof TimonelError && e.diagnostic.code === 'INVALID_INPUT',
    );
  }
  let invoked = false;
  await assert.rejects(
    inspectArtifact({
      ...options,
      get namespace() {
        invoked = true;
        return 'default';
      },
    }),
    TimonelError,
  );
  assert.equal(invoked, false);
  await assert.rejects(inspectArtifact(new Proxy(options, {})), TimonelError);
});

test('admits an exact registered native chart and rejects tampering and extra files', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'timonel-admission-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'artifacts'));
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'sample', version: '1.0.0' },
    values: { count: 1 },
  });
  const result = await rigChart(root, { capabilities }, { project, directory: 'artifacts' });
  const admit = async () => {
    const stage = await mkdtemp(join(project, 'stage-'));
    try {
      const admitted = await admitArtifact(
        project,
        result.artifactPath,
        result.manifest.digest,
        stage,
      );
      assert.deepEqual(admitted.manifest, result.manifest);
      assert.equal(admitted.capabilities.fingerprint, capabilities.fingerprint);
      assert.equal(
        await readFile(join(stage, 'chart/values.yaml'), 'utf8'),
        await readFile(join(project, result.chartPath, 'values.yaml'), 'utf8'),
      );
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  };
  await admit();
  const manifestPath = join(project, result.artifactPath, 'manifest.json');
  const manifest = await readFile(manifestPath);
  await writeFile(manifestPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), manifest]));
  await assert.rejects(
    admit,
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'ARTIFACT_REGISTRY_MISMATCH',
  );
  await writeFile(manifestPath, manifest);
  const file = join(project, result.chartPath, 'values.yaml');
  const original = await readFile(file);
  await writeFile(file, 'count: 42\n');
  await assert.rejects(admit, TimonelError);
  await writeFile(file, original);
  const extra = join(project, result.chartPath, 'extra.yaml');
  await writeFile(extra, 'extra');
  await assert.rejects(admit, TimonelError);
  await rm(extra);
  await rm(file);
  await symlink(join(project, result.artifactPath, 'manifest.json'), file);
  await assert.rejects(admit, TimonelError);
});

test('offline schema gate rejects external references and URI scope changes', () => {
  for (const schema of [
    { $ref: 'https://example.invalid/schema' },
    { $ref: 'file:///etc/passwd' },
    { $id: 'https://example.invalid/base', $ref: '#/definitions/a' },
    { properties: { x: { $dynamicRef: 'https://example.invalid/schema' } } },
    { $schema: 'https://example.invalid/dialect' },
  ])
    assert.throws(
      () => assertOfflineSchema(Buffer.from(JSON.stringify(schema))),
      (e: unknown) =>
        e instanceof TimonelError && e.diagnostic.code === 'INSPECT_SCHEMA_EXTERNAL_REFERENCE',
    );
  assert.doesNotThrow(() =>
    assertOfflineSchema(
      Buffer.from(
        JSON.stringify({
          $schema: 'http://json-schema.org/draft-07/schema#',
          definitions: { a: { type: 'string' } },
          $ref: '#/definitions/a',
        }),
      ),
    ),
  );
});

import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
  link,
  lstat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  TimonelError,
  rigChart,
  type DiagnosticCode,
} from 'timonel';
import { canonicalJson } from '../../dist/compiler/digest.js';
import { readRigDefinition } from '../../dist/compiler/rig.js';

const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });

function chart() {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    values: { count: 1 },
  });
}

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

async function fixture(t: TestContext) {
  const project = await mkdtemp(join(tmpdir(), 'timonel-rig-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const directory = 'artifacts';
  const registry = join(project, directory);
  await mkdir(registry, { mode: 0o700 });
  return { project, directory, registry, options: { project, directory } };
}

test('registers a complete immutable artifact and reuses it only after checking its bytes', async (t) => {
  const { project, registry, options } = await fixture(t);
  const root = chart();
  const overlay = { count: 2 };
  const pending = rigChart(root, { capabilities, overlay }, options);
  overlay.count = 99;
  const a = await pending;
  const expected = await buildArtifact(root, { capabilities, overlay: { count: 2 } });
  assert.deepEqual(a.manifest, expected.manifest);
  assert.equal(a.reused, false);
  assert.ok(Object.isFrozen(a));
  assert.deepEqual(await readdir(registry), [a.manifest.digest.slice(7)]);
  const artifact = join(project, a.artifactPath);
  assert.equal(await readFile(join(artifact, 'manifest.json'), 'utf8'), expected.manifestJson);
  for (const file of expected.files) {
    assert.ok('content' in file);
    assert.equal(await readFile(join(project, a.chartPath, file.path), 'utf8'), file.content);
  }
  assert.ok((await lstat(join(project, a.chartPath, 'templates'))).isDirectory());
  const b = await rigChart(
    root,
    { capabilities, overlay: { count: 2 } },
    {
      ...options,
      expectedFingerprint: capabilities.fingerprint,
    },
  );
  assert.equal(b.reused, true);
  assert.deepEqual(b.manifest, a.manifest);
  assert.equal(b.artifactPath, a.artifactPath);
  assert.equal(b.chartPath, a.chartPath);
  assert.equal(canonicalJson(b.manifest), expected.manifestJson);
  const different = await rigChart(root, { capabilities, overlay: { count: 3 } }, options);
  assert.notEqual(different.artifactPath, a.artifactPath);
  assert.equal((await readdir(registry)).length, 2);
});

test('blocks unexpected fingerprints and malformed inputs before publication', async (t) => {
  const { project, registry, options } = await fixture(t);
  const other = new CapabilityProfile({ kubeVersion: '1.36.0' });
  await assert.rejects(
    rigChart(
      chart(),
      { capabilities },
      {
        ...options,
        expectedFingerprint: other.fingerprint,
      },
    ),
    code('ARTIFACT_FINGERPRINT_MISMATCH'),
  );
  await assert.rejects(
    rigChart(chart(), { capabilities }, { ...options, directory: 'missing' }),
    code('INVALID_INPUT'),
  );
  for (const directory of [
    '../escape',
    '/absolute',
    'artifacts/../artifacts',
    'artifacts//other',
  ]) {
    await assert.rejects(
      rigChart(chart(), { capabilities }, { ...options, directory }),
      code('INVALID_INPUT'),
    );
  }
  await symlink(registry, join(project, 'alias'));
  await assert.rejects(
    rigChart(chart(), { capabilities }, { ...options, directory: 'alias' }),
    TimonelError,
  );
  let getterCalled = false;
  await assert.rejects(
    rigChart(
      chart(),
      {
        get capabilities() {
          getterCalled = true;
          return capabilities;
        },
      },
      options,
    ),
    code('INVALID_INPUT'),
  );
  assert.equal(getterCalled, false);
  assert.throws(
    () => readRigDefinition({ chart: chart(), capabilities, overlay: ['wrong'] }),
    TimonelError,
  );
  assert.throws(() => readRigDefinition({ chart: {}, capabilities }), TimonelError);
  assert.throws(
    () => readRigDefinition({ chart: chart(), capabilities, unexpected: true }),
    TimonelError,
  );
  assert.deepEqual(await readdir(registry), []);
});

test('rejects tampered manifests, modified chart bytes, extra entries, missing files and symlinks without repair', async (t) => {
  const { project, registry, options } = await fixture(t);
  const root = chart();
  const result = await rigChart(root, { capabilities }, options);
  const destination = join(project, result.artifactPath);
  const manifest = join(destination, 'manifest.json');
  const file = join(project, result.chartPath, 'values.yaml');
  const original = await readFile(file);
  const manifestBytes = await readFile(manifest);
  const reject = () =>
    assert.rejects(rigChart(root, { capabilities }, options), code('ARTIFACT_REGISTRY_MISMATCH'));
  await writeFile(manifest, '{}');
  await reject();
  assert.equal(await readFile(manifest, 'utf8'), '{}');
  await writeFile(manifest, manifestBytes);
  await writeFile(file, 'count: 99\n');
  await reject();
  assert.equal(await readFile(file, 'utf8'), 'count: 99\n');
  await writeFile(file, original);
  const extra = join(destination, 'extra');
  await writeFile(extra, 'unexpected');
  await reject();
  await rm(extra);
  await rm(file);
  await reject();
  await writeFile(file, original);
  const outside = join(project, 'outside');
  await writeFile(outside, original);
  await rm(file);
  await symlink(outside, file);
  await reject();
  assert.ok((await lstat(file)).isSymbolicLink());
  await rm(file);
  await link(outside, file);
  await reject();
  assert.equal(await readFile(outside, 'utf8'), original.toString());
  await rm(file);
  await writeFile(file, original);
  assert.equal((await rigChart(root, { capabilities }, options)).reused, true);
  assert.deepEqual(await readdir(registry), [result.manifest.digest.slice(7)]);
});

test('fails closed on a reserved digest and preserves the reservation', async (t) => {
  const { registry, options } = await fixture(t);
  const root = chart();
  const expected = await buildArtifact(root, { capabilities });
  const reservation = '.rig-' + expected.manifest.digest.slice(7) + '.lock';
  await mkdir(join(registry, reservation));
  await assert.rejects(rigChart(root, { capabilities }, options), code('BLOCKING_FINDING'));
  assert.deepEqual(await readdir(registry), [reservation]);
  await rm(join(registry, reservation), { recursive: true });
  assert.equal((await rigChart(root, { capabilities }, options)).reused, false);
});

test('concurrent cooperating writers publish at most one complete digest directory', async (t) => {
  const { registry, options } = await fixture(t);
  const root = chart();
  const results = await Promise.allSettled([
    rigChart(root, { capabilities }, options),
    rigChart(root, { capabilities }, options),
  ]);
  const successes = results.filter((result) => result.status === 'fulfilled');
  assert.ok(successes.length >= 1);
  for (const result of results) {
    if (result.status === 'rejected') assert.ok(code('BLOCKING_FINDING')(result.reason));
  }
  const verified = await rigChart(root, { capabilities }, options);
  assert.equal(verified.reused, true);
  assert.deepEqual(await readdir(registry), [verified.manifest.digest.slice(7)]);
});

test('cleans its private staging tree after a filesystem publication failure', async (t) => {
  const { registry, options } = await fixture(t);
  // A 72-level chart tree with long names exceeds supported POSIX path
  // limits before publication, while the admitted compiler tree remains valid.
  let root = chart();
  for (let depth = 0; depth < 72; depth++) {
    root = new ChartDefinition({
      kind: 'umbrella',
      metadata: { name: 'n'.repeat(60) + String(depth).padStart(2, '0'), version: '1.0.0' },
      dependencies: [{ chart: root }],
    });
  }
  await assert.rejects(rigChart(root, { capabilities }, options), TimonelError);
  assert.deepEqual(await readdir(registry), []);
});

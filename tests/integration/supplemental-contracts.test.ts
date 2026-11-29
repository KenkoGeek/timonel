import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import {
  importChart,
  generateTypes,
  SupplementalContract,
  TimonelError,
  type ImportedChart,
} from 'timonel';
import type { Values as Supported } from '../fixtures/importer/values-types/supported.js';
import type { Values as Contracted } from '../fixtures/importer/values-types/contracted.js';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

test('imports original chart, applies explicit contracts, renders with Helm and replays offline', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'timonel-contract-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = join(root, 'cache');
  await mkdir(cache);
  const helmExecutable = process.env.TIMONEL_TEST_HELM;
  assert.ok(helmExecutable && isAbsolute(helmExecutable));
  const upstream = JSON.stringify({
    type: 'object',
    additionalProperties: false,
    required: ['port', 'feature'],
    properties: { port: { type: 'integer', minimum: 1024 }, feature: true },
  });
  const archive = await chartArchive([
    { name: 'worker/values.schema.json', content: upstream },
    {
      name: 'worker/values.yaml',
      content: 'port: 8080\nfeature:\n  enabled: true\n  labels:\n    team: ops\n',
    },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: worker\ndata:\n  port: {{ .Values.port | quote }}\n  enabled: {{ .Values.feature.enabled | quote }}\n  team: {{ .Values.feature.labels.team | quote }}\n',
    },
  ]);
  const path = join(root, 'worker.tgz');
  await writeFile(path, archive);
  const original = await importChart(
    { kind: 'local', path: 'worker.tgz' },
    { cacheRoot: cache, projectRoot: root, helmExecutable },
  );
  const values = { port: 8080, feature: { enabled: true, labels: { team: 'infra' } } };
  assert.equal(original.report.outcome, 'incomplete');
  assert.equal((await original.validate(values)).outcome, 'blocked');
  const contract = SupplementalContract.read(
    '/properties/feature',
    Buffer.from(
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        required: ['enabled', 'labels'],
        properties: {
          enabled: { type: 'boolean' },
          labels: { type: 'object', additionalProperties: { type: 'string' } },
        },
      }),
    ),
  );
  const view = original.withContracts([contract]);
  assert.equal(view.report.outcome, 'success');
  assert.equal((await view.validate(values)).valid, true);
  assert.equal((await view.validate({ ...values, port: 80 })).valid, false);
  assert.equal(
    (await view.validate({ ...values, feature: { ...values.feature, enabled: 'yes' } })).valid,
    false,
  );
  assert.equal(
    (await view.validate({ ...values, feature: { ...values.feature, extra: true } })).valid,
    false,
  );
  assert.equal(view.lock.serialize(), original.lock.serialize());
  assert.deepEqual(view.readArchive(), archive);
  assert.equal(view.schema.provenance.digest, sha256(upstream));
  assert.match(generateTypes(view).declaration, /readonly "enabled": boolean/);
  const helm = await HelmEngine.verify(helmExecutable);
  const valuesPath = join(root, 'values.json');
  await writeFile(valuesPath, JSON.stringify(values));
  const rendered = await helm.run({
    args: ['template', 'worker', path, '--dry-run=client', '--values', valuesPath],
    cwd: root,
    env: { HOME: root, KUBECONFIG: join(root, 'absent') },
  });
  const resource: unknown = parse(rendered.stdout);
  assert.deepEqual(resource, {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'worker' },
    data: { port: '8080', enabled: 'true', team: 'infra' },
  });
  await unlink(path);
  const replay = await importChart(
    { kind: 'cached', lockDigest: original.lock.digest },
    { cacheRoot: cache },
  );
  assert.equal(replay.schema.complete, false);
  const restored = replay.withContracts([contract]);
  assert.deepEqual(restored.schema.provenance, view.schema.provenance);
  assert.equal(generateTypes(restored).declaration, generateTypes(view).declaration);
  assert.equal((await restored.validate(values)).valid, true);
  await restored.lock.verify(restored.readArchive());
});

const goldenDirectory = new URL('../fixtures/importer/values-types/', import.meta.url);

async function assertGolden(
  chart: ImportedChart,
  profile: 'supported' | 'partial' | 'missing' | 'contracted',
  complete: boolean,
): Promise<void> {
  const expected = await readFile(new URL(profile + '.d.ts', goldenDirectory), 'utf8');
  const result = generateTypes(chart);
  assert.equal(result.declaration, expected, profile);
  assert.equal(result.digest, sha256(expected), profile);
  assert.equal(result.complete, complete, profile);
  assert.equal(chart.report.outcome, complete ? 'success' : 'incomplete', profile);
}

test('certifies all T016 declaration profiles through actual chart imports and offline replay', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'timonel-imported-golden-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');
  await mkdir(cacheRoot);
  const helmExecutable = process.env.TIMONEL_TEST_HELM;
  assert.ok(helmExecutable && isAbsolute(helmExecutable));
  const helm = await HelmEngine.verify(helmExecutable);
  const supportedDocument = await readFile(new URL('supported.json', goldenDirectory));
  const partialDocument = await readFile(new URL('partial.json', goldenDirectory));
  const rootContract = SupplementalContract.read('', supportedDocument);
  const futureDocument = Buffer.from('{"type":"boolean"}');
  const futureContract = SupplementalContract.read('/properties/future', futureDocument);
  const supportedValues: Supported = {
    enabled: false,
    replicas: 0,
    mode: 'safe',
    endpoints: [{ name: 'api', port: 8080 }],
    labels: { team: 'infra' },
    target: null,
  };
  const contractedValues: Contracted = { enabled: true, future: false };
  const cases = [
    { profile: 'supported', document: supportedDocument },
    { profile: 'partial', document: partialDocument },
    { profile: 'missing', document: undefined },
  ] as const;

  for (const { profile, document } of cases) {
    const filename = profile + '.tgz';
    const path = join(root, filename);
    const archive = await chartArchive([
      ...(document === undefined ? [] : [{ name: 'worker/values.schema.json', content: document }]),
      { name: 'worker/values.yaml', content: '{}\n' },
      {
        name: 'worker/templates/probe.yaml',
        content:
          'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: worker\ndata:\n  enabled: {{ .Values.enabled | quote }}\n',
      },
    ]);
    await writeFile(path, archive);
    const chart = await importChart(
      { kind: 'local', path: filename, digest: sha256(archive) },
      { cacheRoot, projectRoot: root, helmExecutable },
    );
    assert.deepEqual(chart.readArchive(), archive);
    assert.equal(chart.source.digest, sha256(archive));
    assert.equal(
      chart.schema.provenance.digest,
      document === undefined ? undefined : sha256(document),
    );
    await assertGolden(chart, profile, profile === 'supported');
    const contract =
      profile === 'partial' ? futureContract : profile === 'missing' ? rootContract : undefined;
    const view = contract === undefined ? chart : chart.withContracts([contract]);
    const derivedProfile = profile === 'partial' ? 'contracted' : 'supported';
    const values = profile === 'partial' ? contractedValues : supportedValues;
    await assertGolden(view, derivedProfile, profile !== 'partial');
    assert.equal(view.lock.serialize(), chart.lock.serialize());
    assert.deepEqual(view.readArchive(), archive);
    assert.equal(view.schema.provenance.digest, chart.schema.provenance.digest);
    assert.deepEqual(
      view.schema.provenance.supplemental,
      contract === undefined ? undefined : [{ pointer: contract.pointer, digest: contract.digest }],
    );
    assert.equal((await view.validate(values)).valid, true);
    if (contract !== undefined) assert.equal((await chart.validate(values)).outcome, 'blocked');

    if (profile === 'partial') {
      assert.equal((await view.validate({ ...contractedValues, future: 'false' })).valid, false);
      assert.equal(
        (await view.validate({ ...contractedValues, external: 'value' })).outcome,
        'blocked',
      );
      assert.equal(
        (await view.validate({ ...contractedValues, unsupported: 'value' })).outcome,
        'blocked',
      );
      assert.throws(
        () =>
          chart.withContracts([SupplementalContract.read('/properties/external', futureDocument)]),
        (error) =>
          error instanceof TimonelError && error.diagnostic.code === 'SUPPLEMENTAL_CONTRACT_UNSAFE',
      );
      // Helm's schema compiler may load external references. Never render this
      // intentionally unsupported upstream document or disable schema checks.
    } else {
      assert.equal((await view.validate({ ...supportedValues, replicas: 11 })).valid, false);
      assert.equal((await view.validate({ ...supportedValues, mode: 'other' })).valid, false);
      const valuesPath = join(root, profile + '.json');
      await writeFile(valuesPath, JSON.stringify(supportedValues));
      const rendered = await helm.run({
        args: ['template', 'worker', path, '--dry-run=client', '--values', valuesPath],
        cwd: root,
        env: { HOME: root, KUBECONFIG: join(root, 'absent') },
      });
      assert.deepEqual(parse(rendered.stdout), {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: 'worker' },
        data: { enabled: 'false' },
      });
    }

    await unlink(path);
    const replay = await importChart(
      { kind: 'cached', lockDigest: chart.lock.digest },
      { cacheRoot },
    );
    await assertGolden(replay, profile, profile === 'supported');
    const restored = contract === undefined ? replay : replay.withContracts([contract]);
    await assertGolden(restored, derivedProfile, profile !== 'partial');
    assert.deepEqual(restored.schema.provenance, view.schema.provenance);
    assert.deepEqual(restored.readArchive(), archive);
    assert.equal(restored.lock.serialize(), chart.lock.serialize());
    assert.equal((await restored.validate(values)).valid, true);
    await restored.lock.verify(restored.readArchive());
  }
});

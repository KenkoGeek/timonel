import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { importChart, generateTypes, SupplementalContract } from 'timonel';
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

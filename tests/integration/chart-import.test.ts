import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { TimonelError, ResolvedChartSource, type DiagnosticCode } from 'timonel';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { acquireLocalChart, acquireRemoteChart } from '../../dist/integrations/helm/acquire.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive, chartMetadata } from '../fixtures/importer/archive.ts';

function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}

test('acquires a real Helm 4 package and replays the original archive digest', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  const dir = await mkdtemp(join(tmpdir(), 'timonel-import-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chart = join(dir, 'worker');
  await mkdir(join(chart, 'templates'), { recursive: true });
  await writeFile(join(chart, 'Chart.yaml'), chartMetadata);
  await writeFile(join(chart, 'values.yaml'), 'enabled: true\n');
  await writeFile(
    join(chart, 'templates', 'probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  enabled: {{ .Values.enabled | quote }}\n',
  );
  const acquired = await acquireLocalChart(engine, dir, {
    kind: 'local',
    path: 'worker',
    version: '1.2.3',
  });
  assert.equal(acquired.source.name, 'worker');
  const bytes = acquired.readArchive();
  await writeFile(join(dir, 'worker.tgz'), bytes);
  const replay = await acquireLocalChart(engine, dir, {
    kind: 'local',
    path: 'worker.tgz',
    version: '1.2.3',
    digest: acquired.source.digest,
  });
  assert.deepEqual(replay.readArchive(), bytes);
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const rendered = await engine.run({
    args: ['template', 'worker', join(dir, 'worker.tgz'), '--dry-run=client'],
    cwd: dir,
    env,
  });
  assert.deepEqual(parseAllDocuments(rendered.stdout)[0]?.toJS(), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'probe' },
    data: { enabled: 'true' },
  });
  await assert.rejects(
    acquireLocalChart(engine, dir, {
      kind: 'local',
      path: 'worker.tgz',
      digest: sha256('different'),
    }),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  const malicious = await chartArchive([{ name: 'worker/../outside', content: 'bad' }]);
  await writeFile(join(dir, 'bad.tgz'), malicious);
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'bad.tgz', digest: sha256(malicious) }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await symlink(join(dir, 'worker.tgz'), join(dir, 'symlink.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'symlink.tgz' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await link(join(dir, 'worker.tgz'), join(dir, 'hardlink.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'hardlink.tgz' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await symlink(join(dir, 'bad.tgz'), join(chart, 'linked.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'worker' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
});

test('rejects unauthorized network and cross-origin credentials before Helm execution', async () => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  const source = ResolvedChartSource.resolve(
    {
      kind: 'repository',
      repository: 'https://charts.example.invalid',
      name: 'worker',
      version: '1.2.3',
    },
    [{ name: 'worker', version: '1.2.3', digest: sha256('fixture') }],
  );
  await assert.rejects(
    acquireRemoteChart(engine, source, { allowNetwork: false }),
    code('CHART_NETWORK_NOT_AUTHORIZED'),
  );
  const password = 'timonel-test-not-a-real-secret';
  await assert.rejects(
    acquireRemoteChart(engine, source, {
      allowNetwork: true,
      credentials: { origin: 'https://other.example.invalid', username: 'user', password },
    }),
    (error: unknown) => {
      assert.ok(code('INVALID_INPUT')(error));
      assert.ok(!JSON.stringify(error).includes(password));
      assert.ok(!String(error).includes(password));
      return true;
    },
  );
});

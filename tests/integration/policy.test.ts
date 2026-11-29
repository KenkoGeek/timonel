import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import {
  CapabilityProfile,
  ChartDefinition,
  evaluateRenderedPolicy,
  importChart,
  rigChart,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

test('real Helm 4.3.2 policy evidence distinguishes pass, blocked and unknown', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const project = await mkdtemp(join(tmpdir(), 'timonel-policy-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'cache'));
  await mkdir(join(project, 'artifacts'));
  const env = {
    HOME: project,
    KUBECONFIG: join(project, 'absent'),
    HELM_CACHE_HOME: join(project, 'helm-cache'),
    HELM_CONFIG_HOME: join(project, 'helm-config'),
    HELM_DATA_HOME: join(project, 'helm-data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: project, env, encoding: 'utf8', timeout: 30_000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  // Opaque upstream chart fixture, not a raw native template authoring API.
  const archive = await chartArchive([
    { name: 'worker/values.yaml', content: 'mode: clean\n' },
    {
      name: 'worker/values.schema.json',
      content: JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['clean', 'duplicate', 'secret', 'generated'] },
          global: { type: 'object', additionalProperties: false },
        },
      }),
    },
    {
      name: 'worker/templates/config.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: policy-fixture\ndata:\n  version: {{ .Capabilities.KubeVersion.Version | quote }}\n',
    },
    {
      name: 'worker/templates/duplicate.yaml',
      content:
        '{{ if eq .Values.mode "duplicate" }}\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: policy-fixture\n{{ end }}\n',
    },
    {
      name: 'worker/templates/secret.yaml',
      content:
        '{{ if eq .Values.mode "secret" }}\napiVersion: v1\nkind: Secret\nmetadata:\n  name: synthetic-sensitive-name\nstringData:\n  synthetic-key: synthetic-value\n{{ end }}\n',
    },
    {
      name: 'worker/templates/generated.yaml',
      content:
        '{{ if eq .Values.mode "generated" }}\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  generateName: policy-fixture-\n{{ end }}\n',
    },
  ]);
  await writeFile(join(project, 'worker.tgz'), archive);
  const imported = await importChart(
    { kind: 'local', path: 'worker.tgz', digest: sha256(archive) },
    { projectRoot: project, cacheRoot: join(project, 'cache'), helmExecutable: helm },
  );
  const platform = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'platform', version: '1.0.0' },
    dependencies: [{ chart: imported, alias: 'primary' }],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: platform }],
  });
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const cases = [
    { mode: 'clean', exit: 0, statuses: ['pass', 'pass', 'pass'] },
    { mode: 'duplicate', exit: 3, statuses: ['pass', 'blocked', 'pass'] },
    { mode: 'secret', exit: 3, statuses: ['pass', 'pass', 'blocked'] },
    { mode: 'generated', exit: 4, statuses: ['pass', 'unknown', 'pass'] },
  ];
  const digests = new Set<string>();
  for (const { mode, exit, statuses } of cases) {
    const result = await rigChart(
      root,
      {
        capabilities,
        overlay: { platform: { primary: { mode } } },
      },
      { project, directory: 'artifacts' },
    );
    digests.add(result.manifest.digest);
    const chart = join(project, result.chartPath);
    if (mode === 'clean')
      assert.match(
        run(
          'lint',
          chart,
          '--strict',
          '--with-subcharts',
          '--kube-version',
          capabilities.kubeVersion,
        ),
        /0 chart\(s\) failed/,
      );
    for (const upgrade of [false, true]) {
      const renderedYaml = run(
        'template',
        'fixture',
        chart,
        '--dry-run=client',
        ...capabilities.templateArgs(),
        ...(upgrade ? ['--is-upgrade'] : []),
      );
      const input = {
        artifactDigest: result.manifest.digest,
        capabilityFingerprint: capabilities.fingerprint,
        renderedYaml,
      };
      const report = evaluateRenderedPolicy(input, { denyInlineSecretData: true });
      assert.equal(report.report.exitCode, exit);
      assert.deepEqual(
        report.rules.map((rule) => rule.status),
        statuses,
      );
      assert.equal(report.documentCount, mode === 'clean' ? 1 : 2);
      assert.equal(report.artifactDigest, result.manifest.digest);
      assert.equal(report.capabilityFingerprint, capabilities.fingerprint);
      assert.equal(report.renderDigest, sha256(renderedYaml));
      assert.deepEqual(report, evaluateRenderedPolicy(input, { denyInlineSecretData: true }));
      for (const sensitive of [
        'synthetic-sensitive-name',
        'synthetic-key',
        'synthetic-value',
        'policy-fixture',
      ]) {
        assert.ok(!JSON.stringify(report).includes(sensitive));
      }
      if (mode === 'secret') assert.equal(evaluateRenderedPolicy(input).report.exitCode, 0);
    }
    assert.deepEqual(
      await readFile(join(chart, 'charts/platform/charts/worker-1.2.3.tgz')),
      archive,
    );
    for (const file of result.manifest.files) {
      assert.equal(sha256(await readFile(join(chart, file.path))), file.digest);
    }
  }
  assert.equal(digests.size, cases.length);
});

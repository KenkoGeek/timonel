import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import {
  CapabilityProfile,
  ChartDefinition,
  importChart,
  rigChart,
  inspectArtifact,
  type InspectOptions,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

test('inspect CLI validates registered mixed charts, detects drift and redacts Helm output', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const project = await mkdtemp(join(tmpdir(), 'timonel-inspect-e2e-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'cache'));
  await mkdir(join(project, 'artifacts'));
  const archive = await chartArchive([
    { name: 'worker/values.yaml', content: 'mode: clean\n' },
    {
      name: 'worker/values.schema.json',
      content: JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: { mode: { type: 'string' }, global: { type: 'object' } },
      }),
    },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: sample\ndata:\n  kube: {{ .Capabilities.KubeVersion.Version | quote }}\n  mode: {{ .Release.IsUpgrade | quote }}\n  value: {{ if eq .Values.mode "random" }}{{ randAlphaNum 32 | quote }}{{ else }}"stable"{{ end }}\n',
    },
    {
      name: 'worker/templates/secret.yaml',
      content:
        '{{ if eq .Values.mode "secret" }}\napiVersion: v1\nkind: Secret\nmetadata:\n  name: synthetic-secret-name\nstringData:\n  synthetic-key: synthetic-value\n{{ end }}\n',
    },
    {
      name: 'worker/templates/fail.yaml',
      content: '{{ if eq .Values.mode "failure" }}{{ fail "synthetic-private-error" }}{{ end }}\n',
    },
  ]);
  await writeFile(join(project, 'worker.tgz'), archive);
  const worker = await importChart(
    { kind: 'local', path: 'worker.tgz', digest: sha256(archive) },
    { projectRoot: project, cacheRoot: join(project, 'cache'), helmExecutable: helm },
  );
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: worker, alias: 'primary' }],
  });
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const register = (mode: string) =>
    rigChart(
      root,
      { capabilities, overlay: { primary: { mode } } },
      { project, directory: 'artifacts' },
    );
  const cli = resolve('dist/cli/index.js');
  for (const [mode, expected] of [
    ['clean', 0],
    ['secret', 3],
    ['random', 4],
    ['failure', 1],
  ] as const) {
    const artifact = await register(mode);
    const options: InspectOptions = {
      project,
      artifact: artifact.artifactPath,
      digest: artifact.manifest.digest,
      helmExecutable: helm,
      release: 'fixture',
      namespace: 'default',
      denyInlineSecretData: true,
    };
    const args: string[] = [
      'inspect',
      '--project',
      project,
      '--artifact',
      artifact.artifactPath,
      '--digest',
      artifact.manifest.digest,
      '--helm',
      helm,
      '--release',
      'fixture',
      '--namespace',
      'default',
      '--deny-inline-secret-data',
      '--json',
    ];
    const run: SpawnSyncReturns<string> = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(run.status, expected, run.stdout + run.stderr);
    assert.equal(run.stderr, '');
    for (const marker of [
      'synthetic-secret-name',
      'synthetic-key',
      'synthetic-value',
      'synthetic-private-error',
    ])
      assert.ok(!run.stdout.includes(marker));
    const report = JSON.parse(run.stdout);
    assert.equal(report.report.exitCode, expected);
    if (mode === 'clean') {
      assert.equal(report.renders.length, 2);
      assert.ok(report.renders.every((r: { samplesMatch: boolean }) => r.samplesMatch));
      assert.deepEqual(report, await inspectArtifact(options));
      const file = join(project, artifact.chartPath, 'values.yaml');
      const original = await readFile(file);
      await writeFile(file, 'tampered');
      const rejected = spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(rejected.status, 3);
      assert.match(rejected.stdout, /ARTIFACT_REGISTRY_MISMATCH/);
      await writeFile(file, original);
    }
    if (mode === 'random') assert.match(run.stdout, /INSPECT_RENDER_NONDETERMINISTIC/);
    if (mode === 'secret') assert.match(run.stdout, /POLICY_SECRET_PAYLOAD/);
    for (const file of artifact.manifest.files)
      assert.equal(
        sha256(await readFile(join(project, artifact.chartPath, file.path))),
        file.digest,
      );
  }
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { CapabilityProfile, ChartCache, ChartLock, ResolvedChartSource } from 'timonel';
import { canonicalJson, sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

const cli = resolve('dist/cli/index.js');

test('rig registers an offline pinned OCI tree and real Helm renders its exact registered bytes', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const project = await mkdtemp(join(tmpdir(), 'timonel-rig-cli-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  for (const dir of ['artifacts', 'cache', 'node_modules']) await mkdir(join(project, dir));
  await symlink(resolve('.'), join(project, 'node_modules/timonel'));
  await writeFile(join(project, 'package.json'), '{"type":"module"}');
  await writeFile(
    join(project, 'voyage.ts'),
    await readFile(new URL('../fixtures/rig/project.ts', import.meta.url)),
  );
  const archive = await chartArchive([
    { name: 'worker/values.yaml', content: 'enabled: true\ncount: 0\n' },
    {
      name: 'worker/values.schema.json',
      content:
        '{"type":"object","additionalProperties":false,"properties":{"enabled":{"type":"boolean"},"count":{"type":"integer"},"global":{"type":"object","additionalProperties":false}}}',
    },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name }}\ndata:\n  count: {{ .Values.count | quote }}\n  kube: {{ .Capabilities.KubeVersion.Version | quote }}\n  widget: {{ .Capabilities.APIVersions.Has "example.invalid/v1/Widget" | quote }}\n  upgrade: {{ .Release.IsUpgrade | quote }}\n',
    },
  ]);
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
          digest: sha256(archive),
          size: archive.byteLength,
        },
      ],
    }),
  );
  const source = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [
      {
        name: 'worker',
        version: '1.2.3',
        digest: sha256(archive),
        manifestDigest: sha256(manifest),
      },
    ],
  );
  const lock = await ChartLock.create(source, archive, manifest);
  await new ChartCache(join(project, 'cache')).put(lock, archive, manifest);
  await writeFile(join(project, 'worker.lock.json'), lock.serialize());
  const profile = new CapabilityProfile({
    kubeVersion: '1.35.0',
    apiVersions: ['example.invalid/v1/Widget'],
  });
  const env = {
    HOME: project,
    PATH: '',
    KUBECONFIG: join(project, 'absent'),
    HELM_CACHE_HOME: join(project, 'helm-cache'),
    HELM_CONFIG_HOME: join(project, 'helm-config'),
    HELM_DATA_HOME: join(project, 'helm-data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: project,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
  const args = (environment: string, fingerprint: string = profile.fingerprint) => [
    'rig',
    '--project',
    project,
    '--entry',
    'voyage.ts',
    '--env',
    environment,
    '--out',
    'artifacts',
    '--offline',
    '--fingerprint',
    fingerprint,
    '--json',
  ];
  assert.match(run(['--help']).stdout, /rig/);
  assert.match(run(['rig', '--help']).stdout, /--fingerprint/);
  const mismatch = run(args('production', 'sha256:' + '0'.repeat(64)));
  assert.equal(mismatch.status, 3, mismatch.stdout + mismatch.stderr);
  assert.match(mismatch.stdout, /ARTIFACT_FINGERPRINT_MISMATCH/);
  assert.deepEqual(await readdir(join(project, 'artifacts')), []);
  const first = run(args('production'));
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const result = JSON.parse(first.stdout);
  assert.equal(result.report.schemaVersion, 1);
  assert.equal(result.capabilityFingerprint, profile.fingerprint);
  assert.equal(result.reused, false);
  const root = join(project, result.artifactPath);
  const chart = join(project, result.chartPath);
  const manifestBytes = await readFile(join(root, 'manifest.json'), 'utf8');
  const registered = JSON.parse(manifestBytes);
  assert.equal(registered.digest, result.digest);
  assert.equal(registered.capabilityFingerprint, profile.fingerprint);
  assert.equal(registered.locks.length, 1);
  assert.equal(registered.locks[0].digest, lock.digest);
  assert.equal(registered.locks[0].manifestDigest, sha256(manifest));
  const archivePath = join(chart, 'charts/platform/charts/worker-1.2.3.tgz');
  assert.deepEqual(await readFile(archivePath), archive);
  assert.equal(
    await readFile(join(root, 'evidence/locks', lock.digest.slice(7) + '.json'), 'utf8'),
    lock.serialize(),
  );
  const schemaPath = join(
    root,
    'evidence/schemas',
    registered.locks[0].schemaProvenanceDigest.slice(7) + '.json',
  );
  const schemaBytes = await readFile(schemaPath);
  assert.equal(sha256(schemaBytes), registered.locks[0].schemaProvenanceDigest);
  const ociPath = join(root, 'evidence/oci', sha256(manifest).slice(7) + '.json');
  assert.deepEqual(await readFile(ociPath), manifest);
  const { digest, ...payload } = registered;
  assert.equal(digest, sha256(canonicalJson(payload)));
  assert.equal(manifestBytes, canonicalJson(registered));
  const second = run(args('production'));
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(JSON.parse(second.stdout).reused, true);
  assert.equal(JSON.parse(second.stdout).digest, result.digest);
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), manifestBytes);
  const qa = run(args('qa'));
  assert.equal(qa.status, 0, qa.stdout + qa.stderr);
  assert.notEqual(JSON.parse(qa.stdout).digest, result.digest);

  const helmRun = (...flags: string[]) =>
    execFileSync(helm, flags, { cwd: project, env, encoding: 'utf8', timeout: 30_000 });
  assert.match(helmRun('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  assert.match(
    helmRun('lint', chart, '--strict', '--with-subcharts', '--kube-version', profile.kubeVersion),
    /0 chart\(s\) failed/,
  );
  for (const upgrade of [false, true]) {
    const rendered = parseAllDocuments(
      helmRun(
        'template',
        'fixture',
        chart,
        '--dry-run=client',
        ...profile.templateArgs(),
        ...(upgrade ? ['--is-upgrade'] : []),
      ),
    );
    assert.equal(rendered.length, 1);
    const doc = rendered[0];
    assert.ok(doc);
    assert.deepEqual(doc.errors, []);
    assert.deepEqual(doc.toJS(), {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'primary' },
      data: { count: '3', kube: 'v1.35.0', widget: 'true', upgrade: String(upgrade) },
    });
  }
  helmRun('package', chart, '--destination', project);
  for (const file of registered.files) {
    const bytes = await readFile(join(chart, file.path));
    assert.equal(sha256(bytes), file.digest);
    assert.equal(bytes.byteLength, file.size);
  }
  for (const path of [ociPath, schemaPath]) {
    const original = await readFile(path);
    await writeFile(path, '{}');
    const corrupt = run(args('production'));
    assert.equal(corrupt.status, 3, corrupt.stdout + corrupt.stderr);
    assert.match(corrupt.stdout, /ARTIFACT_REGISTRY_MISMATCH/);
    assert.equal(await readFile(path, 'utf8'), '{}');
    await writeFile(path, original);
  }
  const lockPath = join(root, 'evidence/locks', lock.digest.slice(7) + '.json');
  await writeFile(lockPath, '{}');
  assert.match(run(args('production')).stdout, /ARTIFACT_REGISTRY_MISMATCH/);
  await writeFile(lockPath, lock.serialize());
  await rm(join(project, 'cache', 'archives', sha256(archive).slice(7)));
  const unavailable = run(args('production'));
  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stdout, /CHART_CACHE/);
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), manifestBytes);
  assert.equal((await readdir(join(project, 'artifacts'))).length, 2);
});

test('rig validates CLI paths and options before executing an entry', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'timonel-rig-invalid-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'artifacts'));
  await writeFile(
    join(project, 'entry.mjs'),
    'throw new Error("do not execute invalid requests");',
  );
  const args = [
    'rig',
    '--project',
    project,
    '--entry',
    'entry.mjs',
    '--env',
    'production',
    '--out',
    'artifacts',
    '--json',
  ];
  const run = (argv: string[]) =>
    spawnSync(process.execPath, [cli, ...argv], {
      cwd: project,
      encoding: 'utf8',
      timeout: 15_000,
    });
  for (const suffix of [
    ['--network'],
    ['--env', 'other'],
    ['--fingerprint', 'wrong'],
    ['--overwrite'],
  ]) {
    const result = run([...args, ...suffix]);
    assert.equal(result.status, 2, result.stdout + result.stderr);
  }
  await symlink(join(project, 'entry.mjs'), join(project, 'alias.mjs'));
  const linked = args.map((arg) => (arg === 'entry.mjs' ? 'alias.mjs' : arg));
  assert.equal(run(linked).status, 2);
  const invalidPath = args.map((arg) => (arg === 'entry.mjs' ? '../entry.mjs' : arg));
  assert.equal(run(invalidPath).status, 2);
  await writeFile(
    join(project, 'entry.mjs'),
    'export const rig = () => ({ chart: {}, capabilities: {} });',
  );
  assert.equal(run(args).status, 2);
  assert.deepEqual(await readdir(join(project, 'artifacts')), []);
});

test('offline CLI blocks fresh acquisition in both module initialization and the async entry', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'timonel-rig-offline-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  for (const dir of ['artifacts', 'cache', 'node_modules']) await mkdir(join(project, dir));
  await symlink(resolve('.'), join(project, 'node_modules/timonel'));
  const path = join(project, 'entry.mjs');
  const args = [
    'rig',
    '--project',
    project,
    '--entry',
    'entry.mjs',
    '--env',
    'production',
    '--out',
    'artifacts',
    '--offline',
    '--json',
  ];
  const configurations = [
    [
      { kind: 'local', path: 'unresolved.tgz' },
      { cacheRoot: join(project, 'cache'), projectRoot: project, helmExecutable: '/absent/helm' },
    ],
    [
      { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
      {
        cacheRoot: join(project, 'cache'),
        helmExecutable: '/absent/helm',
        remote: { allowNetwork: true },
      },
    ],
  ];
  for (const [source, options] of configurations) {
    const acquire =
      'await importChart(' + JSON.stringify(source) + ', ' + JSON.stringify(options) + ');';
    for (const body of [
      acquire + ' export const rig = () => ({});',
      'export const rig = async () => { await Promise.resolve(); ' + acquire + ' return {}; };',
    ]) {
      await writeFile(path, "import { importChart } from 'timonel'; " + body);
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: project,
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(result.status, 3, result.stdout + result.stderr);
      assert.match(result.stdout, /CHART_OFFLINE_ACQUISITION_BLOCKED/);
    }
  }
  assert.deepEqual(await readdir(join(project, 'artifacts')), []);
  assert.deepEqual(await readdir(join(project, 'cache')), []);
});

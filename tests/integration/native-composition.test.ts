import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import {
  CapabilityProfile,
  ChartDefinition,
  Component,
  ChartCache,
  ChartLock,
  ResolvedChartSource,
  importChart,
  compileChartFiles,
  buildArtifact,
  rigChart,
  inspectArtifact,
  diagnosticReport,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';
import { cdk8sFixture } from '../fixtures/native/cdk8s-chart.ts';

function resources(output: string): Map<string, unknown> {
  const result = new Map<string, unknown>();
  for (const document of parseAllDocuments(output)) {
    assert.deepEqual(document.errors, []);
    const value: unknown = document.toJS();
    if (value === null) continue;
    assert.ok(value && typeof value === 'object' && 'kind' in value && 'metadata' in value);
    assert.ok(value.metadata && typeof value.metadata === 'object' && 'name' in value.metadata);
    const identity = String(value.kind) + '/' + String(value.metadata.name);
    assert.ok(!result.has(identity), identity);
    result.set(identity, value);
  }
  return result;
}

test('native cdk8s and pinned OCI archives survive compile, rig, inspect and real Helm packaging', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const project = await mkdtemp(join(tmpdir(), 'timonel-native-mixed-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  for (const dir of ['artifacts', 'cache', 'node_modules']) await mkdir(join(project, dir));
  await symlink(resolve('.'), join(project, 'node_modules/timonel'));
  await writeFile(join(project, 'package.json'), '{"type":"module"}');
  const archive = await chartArchive([
    { name: 'worker/values.yaml', content: 'count: 0\n' },
    {
      name: 'worker/values.schema.json',
      content:
        '{"type":"object","additionalProperties":false,"properties":{"count":{"type":"integer"},"global":{"type":"object"}}}',
    },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name }}\ndata:\n  count: {{ .Values.count | quote }}\n',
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
          size: archive.length,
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
  const worker = await importChart(
    { kind: 'cached', lockDigest: lock.digest },
    { cacheRoot: join(project, 'cache') },
  );
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'child', version: '1.0.0' },
    dependencies: [
      { chart: worker, alias: 'primary' },
      { chart: worker, alias: 'secondary' },
    ],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: child }],
  });
  const fixture = cdk8sFixture();
  const components = [
    new Component({ id: 'fleet', chart: root, resources: fixture.chart }),
    new Component({ id: 'child', chart: child, resources: fixture.nested }),
  ];
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const options = {
    capabilities,
    components,
    overlay: { child: { primary: { count: 2 }, secondary: { count: 3 } } },
  };
  const files = await compileChartFiles(root, options.overlay, components);
  const binaries = files.filter((file) => 'read' in file);
  assert.equal(binaries.length, 1);
  const external = binaries[0];
  assert.ok(external);
  assert.equal(external.path, 'charts/child/charts/worker-1.2.3.tgz');
  assert.deepEqual(external.read(), archive);
  assert.deepEqual(external.readManifest(), manifest);
  assert.equal(external.digest, sha256(archive));
  assert.equal(external.lock.digest, lock.digest);
  const first = await buildArtifact(root, options);
  const second = await buildArtifact(root, { ...options, components: [...components].reverse() });
  assert.equal(first.manifestJson, second.manifestJson);
  const registered = await rigChart(root, options, { project, directory: 'artifacts' });
  assert.deepEqual(registered.manifest, first.manifest);
  assert.equal((await rigChart(root, options, { project, directory: 'artifacts' })).reused, true);
  for (const file of first.manifest.files)
    assert.equal(
      sha256(await readFile(join(project, registered.chartPath, file.path))),
      file.digest,
    );
  assert.deepEqual(await readFile(join(project, registered.chartPath, external.path)), archive);
  assert.deepEqual(
    await readFile(
      join(project, registered.artifactPath, 'evidence/oci', sha256(manifest).slice(7) + '.json'),
    ),
    manifest,
  );
  const inspect = await inspectArtifact({
    project,
    artifact: registered.artifactPath,
    digest: registered.manifest.digest,
    helmExecutable: helm,
    release: 'fleet',
    namespace: 'fixture',
  });
  assert.equal(inspect.report.exitCode, 0);
  assert.ok(inspect.renders.every((mode) => mode.samplesMatch));
  const env = {
    HOME: project,
    KUBECONFIG: join(project, 'absent'),
    HELM_CACHE_HOME: join(project, 'helm-cache'),
    HELM_CONFIG_HOME: join(project, 'helm-config'),
    HELM_DATA_HOME: join(project, 'helm-data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { env, cwd: project, encoding: 'utf8', timeout: 30000 });
  const chartPath = join(project, registered.chartPath);
  assert.match(
    run(
      'lint',
      chartPath,
      '--strict',
      '--with-subcharts',
      '--kube-version',
      '1.35.0',
      '--namespace',
      'fixture',
    ),
    /0 chart\(s\) failed/,
  );
  const render = (path: string) =>
    resources(
      run(
        'template',
        'fleet',
        path,
        '--dry-run=client',
        '--kube-version',
        '1.35.0',
        '--namespace',
        'fixture',
      ),
    );
  const actual = render(chartPath);
  assert.equal(actual.size, 7);
  for (const value of [...fixture.chart.toJson(), ...fixture.nested.toJson()]) {
    const resource: unknown = value;
    assert.ok(
      resource && typeof resource === 'object' && 'kind' in resource && 'metadata' in resource,
    );
    assert.ok(
      resource.metadata && typeof resource.metadata === 'object' && 'name' in resource.metadata,
    );
    assert.deepEqual(
      actual.get(String(resource.kind) + '/' + String(resource.metadata.name)),
      resource,
    );
  }
  assert.deepEqual(actual.get('ConfigMap/primary'), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'primary' },
    data: { count: '2' },
  });
  assert.deepEqual(actual.get('ConfigMap/secondary'), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'secondary' },
    data: { count: '3' },
  });
  assert.match(run('package', chartPath, '--destination', project), /fleet-1\.0\.0\.tgz/);
  assert.deepEqual(render(join(project, 'fleet-1.0.0.tgz')), actual);
  assert.deepEqual(await readFile(join(project, registered.chartPath, external.path)), archive);
  // CLI executes an explicit trusted module; use the same typed fixture in a separate process.
  const fixtureUrl = new URL('../fixtures/native/cdk8s-chart.ts', import.meta.url).href;
  await writeFile(
    join(project, 'voyage.ts'),
    `
    import { ChartDefinition, Component, CapabilityProfile, importChart } from 'timonel';
    import { cdk8sFixture } from ${JSON.stringify(fixtureUrl)};
    export async function rig() {
      const worker = await importChart({kind:'cached',lockDigest:${JSON.stringify(lock.digest)}},{cacheRoot:${JSON.stringify(join(project, 'cache'))}});
      const child = new ChartDefinition({kind:'application',metadata:{name:'child',version:'1.0.0'},dependencies:[{chart:worker,alias:'primary'},{chart:worker,alias:'secondary'}]});
      const chart = new ChartDefinition({kind:'umbrella',metadata:{name:'fleet',version:'1.0.0'},dependencies:[{chart:child}]});
      const fixture = cdk8sFixture();
      return {chart,capabilities:new CapabilityProfile({kubeVersion:'1.35.0'}),components:[new Component({id:'fleet',chart,resources:fixture.chart}),new Component({id:'child',chart:child,resources:fixture.nested})],overlay:{child:{primary:{count:2},secondary:{count:3}}}};
    }
  `,
  );
  const result = execFileSync(
    process.execPath,
    [
      resolve('dist/cli/index.js'),
      'rig',
      '--project',
      project,
      '--entry',
      'voyage.ts',
      '--env',
      'test',
      '--out',
      'artifacts',
      '--offline',
      '--json',
    ],
    { encoding: 'utf8', timeout: 60000 },
  );
  const json: unknown = JSON.parse(result);
  assert.deepEqual(json, {
    report: diagnosticReport([]),
    digest: registered.manifest.digest,
    capabilityFingerprint: registered.manifest.capabilityFingerprint,
    artifactPath: registered.artifactPath,
    chartPath: registered.chartPath,
    reused: true,
  });
  const registeredManifest = await readFile(
    join(project, registered.artifactPath, 'manifest.json'),
    'utf8',
  );
  assert.equal(registeredManifest, first.manifestJson);
  const cliManifest: unknown = JSON.parse(registeredManifest);
  assert.deepEqual(cliManifest, registered.manifest);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { CapabilityProfile, ChartDefinition, buildArtifact, importChart } from 'timonel';
import { canonicalJson, digestCanonical, sha256 } from '../../dist/compiler/digest.js';

test('Helm 4.3.2 renders identical mixed chart bytes under different explicit capabilities', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-capabilities-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'absent'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: dir, env, encoding: 'utf8', timeout: 30_000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const external = join(dir, 'worker');
  await mkdir(join(external, 'templates'), { recursive: true });
  await writeFile(join(external, 'Chart.yaml'), 'apiVersion: v2\nname: worker\nversion: 1.0.0\n');
  await writeFile(join(external, 'values.yaml'), 'enabled: true\n');
  await writeFile(
    join(external, 'values.schema.json'),
    '{"type":"object","additionalProperties":false,"properties":{"enabled":{"type":"boolean"},"global":{"type":"object","additionalProperties":false}}}',
  );
  // Independent opaque upstream fixture; no raw-template authoring API.
  await writeFile(
    join(external, 'templates/probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name | quote }}\ndata:\n' +
      '  kube: {{ .Capabilities.KubeVersion.Version | quote }}\n' +
      '  helm: {{ .Capabilities.HelmVersion.Version | quote }}\n' +
      '  builtin: {{ .Capabilities.APIVersions.Has "v1" | quote }}\n' +
      '  widget: {{ .Capabilities.APIVersions.Has "example.invalid/v1/Widget" | quote }}\n' +
      '  upgrade: {{ .Release.IsUpgrade | quote }}\n',
  );
  run('package', external, '--destination', dir);
  const archivePath = join(dir, 'worker-1.0.0.tgz');
  const bytes = await readFile(archivePath);
  await mkdir(join(dir, 'imports'));
  const imported = await importChart(
    { kind: 'local', path: 'worker-1.0.0.tgz', digest: sha256(bytes) },
    { projectRoot: dir, cacheRoot: join(dir, 'imports'), helmExecutable: helm },
  );
  const platform = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'platform', version: '1.0.0' },
    dependencies: [{ chart: imported, alias: 'primary', conditions: ['primary.enabled'] }],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: platform }],
  });
  const overlay = { platform: { primary: { enabled: true } } };
  const first = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const second = new CapabilityProfile({
    kubeVersion: '1.36.1-gke.1',
    apiVersions: ['example.invalid/v1/Widget'],
  });
  const a = await buildArtifact(root, { capabilities: first, overlay });
  const b = await buildArtifact(root, { capabilities: second, overlay });
  const fileDigests = (result: typeof a) =>
    result.files.map((file) => [file.path, sha256('read' in file ? file.read() : file.content)]);
  assert.deepEqual(fileDigests(a), fileDigests(b));
  assert.notEqual(a.capabilities.fingerprint, b.capabilities.fingerprint);
  assert.equal(
    a.manifestJson,
    (await buildArtifact(root, { capabilities: first, overlay })).manifestJson,
  );
  assert.equal(a.manifest.chartDigest, b.manifest.chartDigest);
  assert.equal(a.manifest.lockDigest, b.manifest.lockDigest);
  assert.notEqual(a.manifest.digest, b.manifest.digest);
  assert.equal(a.manifest.capabilityFingerprint, first.fingerprint);
  assert.equal(b.manifest.capabilityFingerprint, second.fingerprint);
  assert.equal(a.manifest.toolVersions.helm, 'v4.3.2');
  assert.equal(a.manifestJson, canonicalJson(a.manifest));
  const { digest, ...payload } = a.manifest;
  assert.equal(digest, digestCanonical(payload));
  assert.equal(a.manifest.locks.length, 1);
  assert.equal(a.manifest.locks[0]?.digest, imported.lock.digest);
  const chartDir = join(dir, a.manifest.chartPath);
  for (const file of a.files) {
    const target = join(chartDir, file.path);
    await mkdir(dirname(target), { recursive: true });
    if (file.path.endsWith('Chart.yaml'))
      await mkdir(join(dirname(target), 'templates'), { recursive: true });
    await writeFile(target, 'read' in file ? file.read() : file.content);
  }
  assert.match(
    run('lint', chartDir, '--strict', '--with-subcharts', '--kube-version', first.kubeVersion),
    /0 chart\(s\) failed/,
  );
  const render = (profile: CapabilityProfile, upgrade: boolean) => {
    const output = run(
      'template',
      'fixture',
      chartDir,
      '--dry-run=client',
      ...profile.templateArgs(),
      ...(upgrade ? ['--is-upgrade'] : []),
    );
    const docs = parseAllDocuments(output);
    assert.equal(docs.length, 1);
    const doc = docs[0];
    assert.ok(doc);
    assert.deepEqual(doc.errors, []);
    const value: unknown = doc.toJS();
    return value;
  };
  const expected = (kube: string, widget: string, upgrade: string) => ({
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'primary' },
    data: { kube, helm: 'v4.3.2', builtin: 'true', widget, upgrade },
  });
  assert.deepEqual(render(first, false), expected('v1.35.0', 'false', 'false'));
  assert.deepEqual(render(second, true), expected('v1.36.1-gke.1', 'true', 'true'));
  assert.deepEqual(render(first, true), expected('v1.35.0', 'false', 'true'));
  assert.deepEqual(render(second, false), expected('v1.36.1-gke.1', 'true', 'false'));
  run('package', chartDir, '--destination', dir);
  for (const entry of a.manifest.files) {
    const content = await readFile(join(chartDir, entry.path));
    assert.equal(sha256(content), entry.digest);
    assert.equal(content.byteLength, entry.size);
  }
  assert.equal(a.manifest.chartDigest, digestCanonical(a.manifest.files));
});

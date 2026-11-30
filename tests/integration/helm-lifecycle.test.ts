import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments, stringify } from 'yaml';
import { buildArtifact, CapabilityProfile } from 'timonel';
import { readChartArchive } from '../../dist/importer/archive.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { lifecycleFixture } from '../fixtures/native/lifecycle.ts';

const crdPath = 'charts/definitions/crds/voyages.fixtures.timonel.example.yaml';
const hookNames = ['after', 'before', 'helm-test-job', 'helm-test-pod'];
function documents(output: string) {
  const result = new Map<string, unknown>();
  for (const doc of parseAllDocuments(output)) {
    assert.deepEqual(doc.errors, []);
    const data: unknown = doc.toJS();
    if (data === null) continue;
    assert.ok(
      data &&
        typeof data === 'object' &&
        'metadata' in data &&
        data.metadata &&
        typeof data.metadata === 'object' &&
        'name' in data.metadata &&
        typeof data.metadata.name === 'string',
    );
    assert.ok(!result.has(data.metadata.name), 'duplicate resource ' + data.metadata.name);
    result.set(data.metadata.name, data);
  }
  return result;
}
async function put(root: string, path: string, content: string) {
  const dest = join(root, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, content);
}

test('HC10/HC11 native lifecycle annotations and static child CRD match real Helm and packaged replay', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const helm: string = executable;
  const base = await mkdtemp(join(tmpdir(), 'timonel-lifecycle-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_NO_PLUGINS: '1',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: base, env, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const fixture = lifecycleFixture();
  const options = {
    capabilities: new CapabilityProfile({ kubeVersion: '1.37.0' }),
    components: [fixture.component],
    helmExecutable: helm,
  };
  const artifact = await buildArtifact(fixture.definition, options);
  assert.equal(
    (await buildArtifact(fixture.definition, options)).manifestJson,
    artifact.manifestJson,
  );
  const native = join(base, 'native', 'fleet');
  const oracle = join(base, 'oracle', 'fleet');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    await put(native, file.path, file.content);
  }
  const staticBytes = await readFile(join(native, crdPath));
  const evidence = artifact.manifest.files.find((file) => file.path === crdPath);
  assert.ok(evidence);
  assert.equal(evidence.digest, sha256(staticBytes));
  assert.equal(evidence.size, staticBytes.byteLength);
  assert.match(staticBytes.toString('utf8'), /static CRD text/);

  // Independent chart metadata and handwritten lifecycle annotations; workload
  // specs are the original cdk8s fixture, not compiler-rendered documents.
  await put(
    oracle,
    'Chart.yaml',
    'apiVersion: v2\nname: fleet\nversion: 1.0.0\ntype: application\ndependencies:\n- {name: definitions, version: 1.0.0, repository: ""}\n',
  );
  await put(oracle, 'values.yaml', 'includePod: true\n');
  await put(
    oracle,
    'charts/definitions/Chart.yaml',
    'apiVersion: v2\nname: definitions\nversion: 1.0.0\ntype: application\n',
  );
  await put(oracle, 'charts/definitions/values.yaml', '{}\n');
  const independent: Record<string, Record<string, string>> = {
    before: {
      'helm.sh/hook': 'pre-install,pre-upgrade,pre-delete,pre-rollback',
      'helm.sh/hook-weight': '-20',
      'helm.sh/hook-delete-policy': 'before-hook-creation,hook-failed',
      'helm.sh/hook-output-log-policy': 'hook-failed',
    },
    after: {
      'helm.sh/hook': 'post-install,post-upgrade,post-delete,post-rollback',
      'helm.sh/hook-weight': '20',
      'helm.sh/hook-delete-policy': 'hook-succeeded',
      'helm.sh/hook-output-log-policy': 'hook-succeeded,hook-failed',
    },
    'helm-test-job': {
      'helm.sh/hook': 'test',
      'helm.sh/hook-weight': '5',
      'helm.sh/hook-delete-policy': 'before-hook-creation,hook-succeeded',
    },
    'helm-test-pod': {
      'helm.sh/hook': 'test',
      'helm.sh/hook-weight': '0',
      'helm.sh/hook-delete-policy': 'before-hook-creation',
    },
  };
  for (const value of fixture.resources.toJson()) {
    const name: string = value.metadata.name;
    const annotations = independent[name];
    if (annotations) value.metadata.annotations = { ...value.metadata.annotations, ...annotations };
    const body = stringify(value, { lineWidth: 0 });
    await put(
      oracle,
      'templates/' + name + '.yaml',
      name === 'helm-test-pod' ? '{{ if .Values.includePod }}\n' + body + '{{ end }}\n' : body,
    );
  }
  await put(
    oracle,
    crdPath,
    `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: voyages.fixtures.timonel.example
spec:
  group: fixtures.timonel.example
  names: {plural: voyages, singular: voyage, kind: Voyage}
  scope: Namespaced
  conversion: {strategy: None}
  versions:
  - name: v1
    served: true
    storage: true
    subresources: {status: {}}
    schema:
      openAPIV3Schema:
        type: object
        required: [spec]
        properties:
          spec:
            type: object
            required: [replicas]
            properties:
              replicas: {type: integer, minimum: 0, maximum: 5}
              message:
                type: string
                description: '{{ fail "static CRD text" }}'
                maxLength: 64
              routes: {type: array, items: {type: string}, maxItems: 5}
          status: {type: object, properties: {ready: {type: boolean}}}
  - name: v1beta1
    served: true
    storage: false
    schema:
      openAPIV3Schema:
        type: object
        properties:
          spec: {type: object, properties: {replicas: {type: integer, minimum: 0}}}
`,
  );
  for (const path of [native, oracle]) {
    await mkdir(join(path, 'charts/definitions/templates'), { recursive: true });
    assert.match(
      run('lint', path, '--strict', '--with-subcharts', '--kube-version', '1.37.0'),
      /0 chart\(s\) failed/,
    );
  }
  function render(path: string, ...flags: string[]) {
    return documents(
      run('template', 'fixture', path, '--dry-run=client', '--kube-version', '1.37.0', ...flags),
    );
  }
  const profiles = [
    { flags: [], names: ['ordinary', ...hookNames] },
    { flags: ['--is-upgrade'], names: ['ordinary', ...hookNames] },
    { flags: ['--skip-tests'], names: ['ordinary', 'before', 'after'] },
    { flags: ['--no-hooks'], names: ['ordinary'] },
    {
      flags: ['--set', 'includePod=false'],
      names: ['ordinary', 'before', 'after', 'helm-test-job'],
    },
    {
      flags: ['--include-crds'],
      names: ['ordinary', ...hookNames, 'voyages.fixtures.timonel.example'],
    },
    {
      flags: ['--include-crds', '--no-hooks'],
      names: ['ordinary', 'voyages.fixtures.timonel.example'],
    },
  ];
  for (const { flags, names } of profiles) {
    const actual = render(native, ...flags);
    assert.deepEqual([...actual.keys()].sort(), [...names].sort(), flags.join(' '));
    assert.deepEqual(actual, render(oracle, ...flags), flags.join(' '));
    assert.deepEqual(render(native, ...flags), actual);
  }
  const crds = documents(run('show', 'crds', native));
  assert.deepEqual(crds, documents(run('show', 'crds', oracle)));
  assert.equal(crds.size, 1);
  await mkdir(join(base, 'packed'));
  run('package', native, '--destination', join(base, 'packed'));
  const packed = join(base, 'packed/fleet-1.0.0.tgz');
  const bytes = await readFile(packed);
  const archive = await readChartArchive(bytes, sha256(bytes));
  const original = archive.files.find((file) => file.path === crdPath);
  assert.ok(original);
  assert.deepEqual(Buffer.from(original.read()), staticBytes);
  for (const { flags } of profiles)
    assert.deepEqual(render(packed, ...flags), render(native, ...flags));
  t.diagnostic(
    'Seven render profiles, four annotated hook resources, static CRD byte integrity and packed replay passed. Client rendering never executes Jobs or Pods.',
  );
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { KubeJob } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  bindConfigMapData,
  buildArtifact,
  CapabilityProfile,
  conditionResource,
  registerHook,
  valuesRef,
} from 'timonel';
import { lifecycleFixture } from '../fixtures/native/lifecycle.ts';

interface HookRun {
  name: string;
  last_run: { phase: string; started_at: string; completed_at: string };
}
interface ReleaseRecord {
  hooks: HookRun[];
  info: { status: string };
}

const crd = 'voyages.fixtures.timonel.example';
const group = 'fixtures.timonel.example';

test('T084 real lifecycle on an isolated disposable Kubernetes cluster', async (t) => {
  const {
    TIMONEL_TEST_HELM: helm,
    TIMONEL_TEST_RUN_DIR: base,
    TIMONEL_TEST_CLUSTER: cluster,
    TIMONEL_TEST_WORKLOAD_IMAGE: image,
    KUBECONFIG: config,
  } = process.env;
  assert.ok(
    helm &&
      isAbsolute(helm) &&
      base &&
      isAbsolute(base) &&
      cluster &&
      /^timonel-t084-[0-9a-f]{12}$/.test(cluster),
  );
  assert.equal(config, join(base, 'kubeconfig'));
  assert.equal(image, 'timonel-fixture/busybox:' + cluster);
  assert.ok(config && image);
  const context = 'kind-' + cluster;
  const ns = 'lifecycle';
  const checkpoint = (message: string) => {
    console.log('CHECKPOINT: ' + message);
    t.diagnostic(message);
  };
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: base,
    KUBECONFIG: config,
    HELM_NO_PLUGINS: '1',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  const exec = (exe: string, args: string[], input?: string) =>
    execFileSync(exe, args, {
      env,
      cwd: base,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      ...(input === undefined ? {} : { input }),
    });
  const kube = (...args: string[]) =>
    exec('kubectl', [
      '--kubeconfig',
      config,
      '--context',
      context,
      '--namespace',
      ns,
      '--request-timeout=90s',
      ...args,
    ]);
  const h = (...args: string[]) => {
    const result = spawnSync(
      helm,
      [...args, '--kubeconfig', config, '--kube-context', context, '--namespace', ns],
      {
        env,
        cwd: base,
        encoding: 'utf8',
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw Object.assign(new Error('Helm ' + args[0] + ' failed: ' + result.stderr), {
        stdout: result.stdout,
        stderr: result.stderr,
      });
    return result.stdout + '\n' + result.stderr;
  };
  assert.equal(kube('config', 'get-contexts', '-o', 'name').trim(), context);
  assert.equal(kube('config', 'current-context').trim(), context);
  const version = JSON.parse(kube('version', '-o', 'json'));
  assert.equal(version.serverVersion.gitVersion, 'v1.37.0');
  const nodes = JSON.parse(kube('get', 'nodes', '-o', 'json'));
  assert.equal(nodes.items.length, 1);
  assert.equal(nodes.items[0].metadata.name, cluster + '-control-plane');
  assert.equal(kube('get', '--raw', '/readyz').trim(), 'ok');

  const fixture = lifecycleFixture({ image });
  const v = valuesRef<{ mode: string; failHook: boolean }>();
  bindConfigMapData(fixture.ordinary, 'mode', v.field('mode'));
  const job = (name: string, command: string) =>
    new KubeJob(fixture.resources, name, {
      metadata: { name },
      spec: {
        backoffLimit: 0,
        template: {
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            containers: [
              { name: 'check', image, imagePullPolicy: 'Never', command: ['sh', '-c', command] },
            ],
          },
        },
      },
    });
  const second = job('second', 'printf SECOND_HOOK_OK');
  registerHook(second, {
    events: ['pre-install', 'pre-upgrade', 'pre-delete', 'pre-rollback'],
    weight: -10,
    deletePolicies: ['hook-succeeded', 'before-hook-creation'],
    outputLogPolicies: ['hook-succeeded'],
  });
  const failure = job('fail-hook', 'printf EXPECTED_HOOK_FAILURE; exit 7');
  registerHook(failure, {
    events: ['pre-upgrade'],
    weight: 0,
    deletePolicies: ['before-hook-creation', 'hook-failed'],
    outputLogPolicies: ['hook-failed'],
  });
  conditionResource(failure, v.field('failHook'));

  const artifact = await buildArtifact(fixture.definition, {
    capabilities: new CapabilityProfile({ kubeVersion: '1.37.0' }),
    components: [fixture.component],
    overlay: { mode: 'normal', failHook: false },
    helmExecutable: helm,
  });
  const path = join(base, 'fleet');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    const dest = join(path, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.content);
  }
  await mkdir(join(base, 'packages'));
  h('package', path, '--destination', join(base, 'packages'));
  const packed = join(base, 'packages/fleet-1.0.0.tgz');
  assert.ok((await readFile(packed)).length);
  checkpoint('Compiled artifact: ' + artifact.manifest.digest);
  const missing = (kind: string, name: string) =>
    assert.equal(kube('get', kind, name, '--ignore-not-found', '-o', 'name').trim(), '');
  const field = (kind: string, name: string, jsonpath: string) =>
    kube('get', kind, name, '-o', 'jsonpath=' + jsonpath).trim();
  const mode = () => field('configmap', 'ordinary', '{.data.mode}');
  function release(revision: number): ReleaseRecord {
    // Decode only the isolated test release metadata; never print storage secrets.
    const encoded = field('secret', 'sh.helm.release.v1.fixture.v' + revision, '{.data.release}');
    return JSON.parse(
      gunzipSync(Buffer.from(Buffer.from(encoded, 'base64').toString('utf8'), 'base64')).toString(
        'utf8',
      ),
    );
  }
  function completed(revision: number, names: string[]) {
    const record = release(revision);
    for (const name of names)
      assert.equal(
        record.hooks.find((hook) => hook.name === name)?.last_run.phase,
        'Succeeded',
        name,
      );
    const a = record.hooks.find((hook) => hook.name === 'before')?.last_run;
    const b = record.hooks.find((hook) => hook.name === 'second')?.last_run;
    const c = record.hooks.find((hook) => hook.name === 'after')?.last_run;
    assert.ok(a && b && c);
    assert.ok(Date.parse(a.completed_at) <= Date.parse(b.started_at));
    assert.ok(Date.parse(b.completed_at) <= Date.parse(c.started_at));
  }
  function successful(output: string) {
    assert.match(output, /SECOND_HOOK_OK/);
    assert.match(output, /fixture/);
    assert.equal(field('job', 'before', '{.status.succeeded}'), '1');
    missing('job', 'second');
    missing('job', 'after');
  }
  const flags = ['--timeout', '90s', '--wait=watcher'];
  h('install', 'skip-crds', packed, '--create-namespace', '--skip-crds', '--no-hooks', ...flags);
  missing('crd', crd);
  h('uninstall', 'skip-crds', '--no-hooks', '--timeout', '90s');
  checkpoint('skip-crds and no-hooks leave CRD absent');

  successful(h('install', 'fixture', packed, ...flags));
  completed(1, ['before', 'second', 'after']);
  const beforeUid = field('job', 'before', '{.metadata.uid}');
  assert.ok(beforeUid);
  kube('wait', '--for=condition=Established', 'crd/' + crd, '--timeout=60s');
  const uid = field('crd', crd, '{.metadata.uid}');
  assert.ok(uid);
  const crdSpec = field('crd', crd, '{.spec.versions}');
  const discovery = JSON.parse(kube('get', '--raw', '/apis/' + group + '/v1'));
  assert.ok(discovery.resources.some((item: { name: string }) => item.name === 'voyages'));
  const resource = (replicas: number) =>
    JSON.stringify({
      apiVersion: group + '/v1',
      kind: 'Voyage',
      metadata: { name: 'fixture', namespace: ns },
      spec: { replicas, message: 'valid', routes: ['a'], unknown: 'pruned' },
    });
  const apply = (data: string) =>
    exec(
      'kubectl',
      [
        '--kubeconfig',
        config,
        '--context',
        context,
        '--namespace',
        ns,
        'create',
        '--validate=ignore',
        '-f',
        '-',
        '-o',
        'json',
      ],
      data,
    );
  assert.throws(() => apply(resource(6)), /maximum|less than or equal to 5/i);
  const created = JSON.parse(apply(resource(2)));
  assert.equal(created.spec.replicas, 2);
  assert.equal(Object.hasOwn(created.spec, 'unknown'), false);
  kube(
    'patch',
    'voyages.' + group,
    'fixture',
    '--subresource=status',
    '--type=merge',
    '-p',
    '{"status":{"ready":true}}',
  );
  assert.equal(field('voyages.' + group, 'fixture', '{.status.ready}'), 'true');
  const beta = JSON.parse(
    kube('get', '--raw', '/apis/' + group + '/v1beta1/namespaces/' + ns + '/voyages/fixture'),
  );
  assert.equal(beta.spec.replicas, 2);
  checkpoint(
    'Install hooks, weight order, delete/log policies, CRD Established, discovery, valid/invalid instances, pruning, status and second served version passed',
  );

  successful(h('upgrade', 'fixture', packed, '--set', 'mode=upgraded', ...flags));
  completed(2, ['before', 'second', 'after']);
  assert.notEqual(field('job', 'before', '{.metadata.uid}'), beforeUid);
  assert.equal(mode(), 'upgraded');
  successful(h('rollback', 'fixture', '1', ...flags));
  completed(3, ['before', 'second', 'after']);
  assert.equal(mode(), 'normal');
  assert.equal(field('crd', crd, '{.metadata.uid}'), uid);
  assert.equal(field('crd', crd, '{.spec.versions}'), crdSpec);
  checkpoint(
    'Upgrade and rollback hooks executed; before-hook-creation recreated Job; CRD unchanged',
  );

  for (let i = 0; i < 2; i++) {
    const result = h('test', 'fixture', '--logs', '--timeout', '90s');
    assert.match(result, /Phase:\s+Succeeded/);
    const record = release(3);
    for (const name of ['helm-test-pod', 'helm-test-job'])
      assert.equal(record.hooks.find((hook) => hook.name === name)?.last_run.phase, 'Succeeded');
    assert.equal(field('pod', 'helm-test-pod', '{.status.phase}'), 'Succeeded');
    missing('job', 'helm-test-job');
  }
  checkpoint('Real Helm test Pod and Job succeeded twice, with cleanup');

  assert.throws(
    () => h('upgrade', 'fixture', packed, '--set', 'failHook=true', ...flags),
    (error: unknown) => {
      assert.ok(error instanceof Error && 'stdout' in error && 'stderr' in error);
      assert.match(String(error.stdout) + String(error.stderr), /EXPECTED_HOOK_FAILURE/);
      return true;
    },
  );
  missing('job', 'fail-hook');
  assert.equal(release(4).info.status, 'failed');
  assert.equal(mode(), 'normal');
  successful(h('rollback', 'fixture', '3', ...flags));
  completed(5, ['before', 'second', 'after']);
  const uninstallUid = field('job', 'before', '{.metadata.uid}');
  const output = h('uninstall', 'fixture', '--timeout', '90s');
  assert.match(output, /SECOND_HOOK_OK/);
  assert.match(output, /fixture/);
  assert.equal(field('job', 'before', '{.status.succeeded}'), '1');
  assert.notEqual(field('job', 'before', '{.metadata.uid}'), uninstallUid);
  missing('job', 'after');
  missing('job', 'second');
  missing('configmap', 'ordinary');
  assert.equal(field('crd', crd, '{.metadata.uid}'), uid);
  assert.equal(field('voyages.' + group, 'fixture', '{.spec.replicas}'), '2');
  checkpoint(
    'Failed upgrade propagated hook logs and deleted failed Job; recovery rollback and uninstall hooks passed; CRD and custom instance retained',
  );
});

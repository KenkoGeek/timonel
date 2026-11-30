import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  Component,
  createConfigMap,
  createSecret,
  createServiceAccount,
  createNamespace,
  createRole,
  createClusterRole,
  createPriorityClass,
  createVolumeAttributesClass,
  createRoleBinding,
  createClusterRoleBinding,
  createStorageClass,
  createIngressClass,
  createRuntimeClass,
  kubernetesApiAvailable,
  type KubernetesVersion,
} from 'timonel';
import { connectDisposableCluster } from './support/cluster.ts';

test('versioned built-in schemas: strict server admission and real Helm installation', async (t) => {
  const { helm, base, namespace, kubeVersion, kube, kubeInput, h } =
    connectDisposableCluster('schema-fixture');
  const contracts = {
    'v1.34.0': '1.34.0',
    'v1.35.0': '1.35.0',
    'v1.36.1': '1.36.0',
    'v1.37.0': '1.37.0',
  } as const satisfies Record<string, KubernetesVersion>;
  assert.ok(Object.hasOwn(contracts, kubeVersion));
  const v = contracts[kubeVersion as keyof typeof contracts];
  t.diagnostic('Exact server ' + kubeVersion + '; schema contract ' + v);

  const resources = new Chart(new App(), 'schema');
  const metadata = (name: string) => ({ name, namespace });
  createNamespace(v, resources, 'namespace', { metadata: { name: 'schema-extra' } });
  createConfigMap(v, resources, 'config', {
    metadata: metadata('schema-config'),
    data: { key: 'value' },
    binaryData: { bytes: 'YQ==' },
  });
  createSecret(v, resources, 'secret', {
    metadata: metadata('schema-secret'),
    data: { bytes: 'YQ==' },
  });
  createServiceAccount(v, resources, 'account', {
    metadata: metadata('schema-account'),
    automountServiceAccountToken: false,
  });
  createRole(v, resources, 'role', {
    metadata: metadata('schema-role'),
    rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }],
  });
  createClusterRole(v, resources, 'cluster-role', {
    metadata: { name: 'schema-cluster-role' },
    rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }],
  });
  createPriorityClass(v, resources, 'priority', {
    metadata: { name: 'schema-priority' },
    value: 1000,
    preemptionPolicy: 'Never',
  });
  createVolumeAttributesClass(v, resources, 'volume', {
    metadata: { name: 'schema-volume' },
    driverName: 'test.csi.example',
    parameters: { tier: 'gold' },
  });
  createRoleBinding(v, resources, 'binding', {
    metadata: metadata('schema-binding'),
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'schema-role' },
    subjects: [{ kind: 'ServiceAccount', name: 'schema-account', namespace }],
  });
  createClusterRoleBinding(v, resources, 'cluster-binding', {
    metadata: { name: 'schema-cluster-binding' },
    roleRef: {
      apiGroup: 'rbac.authorization.k8s.io',
      kind: 'ClusterRole',
      name: 'schema-cluster-role',
    },
    subjects: [{ kind: 'ServiceAccount', name: 'schema-account', namespace }],
  });
  createStorageClass(v, resources, 'storage', {
    metadata: { name: 'schema-storage' },
    provisioner: 'test.csi.example',
    reclaimPolicy: 'Retain',
    volumeBindingMode: 'WaitForFirstConsumer',
    allowVolumeExpansion: false,
    parameters: { tier: 'gold' },
    allowedTopologies: [
      {
        matchLabelExpressions: [
          { key: 'topology.kubernetes.io/zone', values: ['test-a', 'test-b'] },
        ],
      },
    ],
  });
  createIngressClass(v, resources, 'ingress', {
    metadata: { name: 'schema-ingress' },
    spec: {
      controller: 'test.example/ingress',
      parameters: { kind: 'ConfigMap', name: 'schema-config', scope: 'Namespace', namespace },
    },
  });
  createRuntimeClass(v, resources, 'runtime', {
    metadata: { name: 'schema-runtime' },
    handler: 'runc',
    scheduling: { nodeSelector: { 'kubernetes.io/os': 'linux' } },
  });
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'schema-fixture', version: '1.0.0' },
  });
  const artifact = await buildArtifact(definition, {
    capabilities: new CapabilityProfile({ kubeVersion: v }),
    helmExecutable: helm,
    components: [new Component({ id: 'schema', chart: definition, resources })],
  });
  const chart = join(base, 'schema-chart');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    const dest = join(chart, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.content);
  }
  kube('create', 'namespace', namespace);
  const rendered = h('template', 'schema-fixture', chart, '--dry-run=client', '--kube-version', v);
  const admitted = kubeInput(
    rendered,
    'create',
    '--dry-run=server',
    '--validate=strict',
    '-f',
    '-',
    '-o',
    'name',
  );
  const expected = [
    'namespace/schema-extra',
    'configmap/schema-config',
    'secret/schema-secret',
    'serviceaccount/schema-account',
    'role.rbac.authorization.k8s.io/schema-role',
    'clusterrole.rbac.authorization.k8s.io/schema-cluster-role',
    'priorityclass.scheduling.k8s.io/schema-priority',
    'volumeattributesclass.storage.k8s.io/schema-volume',
    'rolebinding.rbac.authorization.k8s.io/schema-binding',
    'clusterrolebinding.rbac.authorization.k8s.io/schema-cluster-binding',
    'storageclass.storage.k8s.io/schema-storage',
    'ingressclass.networking.k8s.io/schema-ingress',
    'runtimeclass.node.k8s.io/schema-runtime',
  ];
  assert.deepEqual(admitted.trim().split('\n').sort(), expected.sort());
  assert.equal(
    kube('get', 'configmap', 'schema-config', '--ignore-not-found', '-o', 'name').trim(),
    '',
  );
  t.diagnostic(
    'Thirteen generated manifests admitted by strict server-side dry-run; no resources persisted',
  );
  assert.throws(
    () =>
      kubeInput(
        JSON.stringify({
          apiVersion: 'v1',
          kind: 'ConfigMap',
          metadata: metadata('invalid'),
          data: { x: 'value' },
          unexpected: true,
        }),
        'create',
        '--dry-run=server',
        '--validate=strict',
        '-f',
        '-',
      ),
    /unknown field|strict decoding|unknown.*unexpected/i,
  );
  const group = 'rbac.authorization.k8s.io';
  // Independent malformed manifests verify the API server, not just our validator.
  const invalidResources = [
    {
      apiVersion: group + '/v1',
      kind: 'RoleBinding',
      metadata: metadata('invalid-binding'),
      roleRef: { apiGroup: group, kind: 'Pod', name: 'role' },
    },
    {
      apiVersion: group + '/v1',
      kind: 'ClusterRoleBinding',
      metadata: { name: 'invalid-cluster-binding' },
      roleRef: { apiGroup: group, kind: 'Role', name: 'role' },
    },
    {
      apiVersion: 'storage.k8s.io/v1',
      kind: 'StorageClass',
      metadata: { name: 'invalid-storage' },
      provisioner: 'test.csi.example',
      reclaimPolicy: 'Recycle',
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'IngressClass',
      metadata: { name: 'invalid-ingress' },
      spec: {
        controller: 'test.example/ingress',
        parameters: { kind: 'ConfigMap', name: 'config', scope: 'Namespace' },
      },
    },
    {
      apiVersion: 'node.k8s.io/v1',
      kind: 'RuntimeClass',
      metadata: { name: 'invalid-runtime' },
      handler: 'Bad_Handler',
    },
  ];
  for (const manifest of invalidResources) {
    assert.throws(
      () =>
        kubeInput(
          JSON.stringify(manifest),
          'create',
          '--dry-run=server',
          '--validate=strict',
          '-f',
          '-',
        ),
      /invalid|unsupported|not supported|required|must be/i,
      manifest.kind,
    );
  }
  t.diagnostic('Five independent invalid manifests rejected by server admission');
  const discovery = JSON.parse(kube('get', '--raw', '/apis/storage.k8s.io/v1'));
  assert.ok(
    discovery.resources.some(
      (r: { name: string; kind: string }) =>
        r.name === 'volumeattributesclasses' && r.kind === 'VolumeAttributesClass',
    ),
  );
  for (const api of ['v1alpha1', 'v1beta1']) {
    const path = '/apis/storage.k8s.io/' + api + '/volumeattributesclasses';
    const candidate = kubernetesApiAvailable(v, 'storage.k8s.io/' + api, 'VolumeAttributesClass');
    let served = false;
    try {
      const result = JSON.parse(kube('get', '--raw', path));
      assert.equal(result.kind, 'VolumeAttributesClassList');
      served = true;
    } catch (error) {
      // Only an explicit NotFound is an observation of absence; other failures
      // must not be misclassified as removed APIs.
      assert.ok(error instanceof Error);
      assert.match(error.message, /not found|NotFound|could not find/i);
    }
    if (!candidate) assert.equal(served, false, api + ' is absent from the pinned inventory');
    t.diagnostic(
      'VolumeAttributesClass ' + api + ': static candidate=' + candidate + ', served=' + served,
    );
  }
  t.diagnostic(
    'Stable VolumeAttributesClass discovered; APIs absent from the pinned inventory are not served',
  );
  h('install', 'schema-fixture', chart, '--wait=watcher', '--timeout', '90s');
  for (const name of expected) assert.ok(kube('get', name, '-o', 'name').trim(), name);
  assert.equal(kube('get', 'configmap', 'schema-config', '-o', 'jsonpath={.data.key}'), 'value');
  const read = (kind: string, name: string) => JSON.parse(kube('get', kind, name, '-o', 'json'));
  const roleBinding = read('rolebinding', 'schema-binding');
  assert.equal(roleBinding.roleRef.kind, 'Role');
  assert.equal(roleBinding.subjects[0].namespace, namespace);
  const clusterBinding = read('clusterrolebinding', 'schema-cluster-binding');
  assert.equal(clusterBinding.roleRef.kind, 'ClusterRole');
  assert.equal(clusterBinding.subjects[0].name, 'schema-account');
  const storage = read('storageclass', 'schema-storage');
  assert.equal(storage.reclaimPolicy, 'Retain');
  assert.equal(storage.allowVolumeExpansion, false);
  assert.equal(storage.allowedTopologies[0].matchLabelExpressions[0].values[1], 'test-b');
  const ingress = read('ingressclass', 'schema-ingress');
  assert.equal(ingress.spec.parameters.scope, 'Namespace');
  assert.equal(ingress.spec.parameters.namespace, namespace);
  const runtime = read('runtimeclass', 'schema-runtime');
  assert.equal(runtime.handler, 'runc');
  assert.equal(runtime.scheduling.nodeSelector['kubernetes.io/os'], 'linux');
  t.diagnostic('Persisted fields for five extended families verified');
  h('uninstall', 'schema-fixture', '--timeout', '90s');
  // Namespace deletion is asynchronous even after Helm returns.
  kube('wait', '--for=delete', 'namespace/schema-extra', '--timeout=90s');
  for (const name of expected)
    assert.equal(kube('get', name, '--ignore-not-found', '-o', 'name').trim(), '');
  t.diagnostic('Actual Helm installation and uninstall verified for thirteen resource families');
});

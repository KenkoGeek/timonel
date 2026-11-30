import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import {
  KubeVolumeAttributesClassV1Alpha1,
  KubeVolumeAttributesClassV1Beta1,
} from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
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
  kubernetesSchemaEvidence,
  compileCdk8sChart,
  compile,
  ChartDefinition,
  CapabilityProfile,
  Component,
  TimonelError,
  type KubernetesVersion,
} from 'timonel';
const versions = [
  '1.34.0',
  '1.35.0',
  '1.36.0',
  '1.37.0',
] as const satisfies readonly KubernetesVersion[];
const kinds = [
  'ConfigMap',
  'Secret',
  'ServiceAccount',
  'Namespace',
  'Role',
  'ClusterRole',
  'PriorityClass',
  'VolumeAttributesClass',
  'RoleBinding',
  'ClusterRoleBinding',
  'StorageClass',
  'IngressClass',
  'RuntimeClass',
] as const;
test('all 52 generated profiles construct and synthesize exact upstream kinds', async () => {
  for (const version of versions) {
    const chart = new Chart(new App(), 'fixture');
    const config = createConfigMap(version, chart, 'config', {
      metadata: { name: 'config' },
      data: { value: 'text' },
      binaryData: { bytes: 'YQ==' },
      immutable: false,
    });
    createSecret(version, chart, 'secret', {
      metadata: { name: 'secret' },
      data: { bytes: 'YQ==' },
    });
    createServiceAccount(version, chart, 'account', {
      metadata: { name: 'account' },
      imagePullSecrets: [{ name: 'secret' }],
      automountServiceAccountToken: false,
    });
    createNamespace(version, chart, 'namespace', { metadata: { name: 'fixture' } });
    createRole(version, chart, 'role', {
      metadata: { name: 'role' },
      rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }],
    });
    createClusterRole(version, chart, 'cluster-role', {
      metadata: { name: 'cluster-role' },
      rules: [{ nonResourceURLs: ['/healthz'], verbs: ['get'] }],
    });
    createPriorityClass(version, chart, 'priority', {
      metadata: { name: 'priority' },
      value: 1000,
    });
    createVolumeAttributesClass(version, chart, 'volume', {
      metadata: { name: 'volume' },
      driverName: 'test.csi.example',
      parameters: { tier: 'gold' },
    });
    createRoleBinding(version, chart, 'binding', {
      metadata: { name: 'binding', namespace: 'fixture' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'role' },
      subjects: [{ kind: 'ServiceAccount', name: 'account' }],
    });
    createClusterRoleBinding(version, chart, 'cluster-binding', {
      metadata: { name: 'cluster-binding' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'cluster-role' },
      subjects: [
        { kind: 'ServiceAccount', name: 'account', namespace: 'fixture' },
        { kind: 'User', name: 'fixture-user', apiGroup: 'rbac.authorization.k8s.io' },
      ],
    });
    createStorageClass(version, chart, 'storage', {
      metadata: { name: 'storage' },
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
    createIngressClass(version, chart, 'ingress', {
      metadata: { name: 'ingress' },
      spec: {
        controller: 'test.example/ingress-controller',
        parameters: { kind: 'ConfigMap', name: 'config', scope: 'Namespace', namespace: 'fixture' },
      },
    });
    createRuntimeClass(version, chart, 'runtime', {
      metadata: { name: 'runtime' },
      handler: 'runc',
      scheduling: { nodeSelector: { 'kubernetes.io/os': 'linux' } },
    });
    const manifests = chart.toJson();
    assert.deepEqual(manifests.map((item) => item.kind).sort(), [...kinds].sort());
    assert.equal(config.toJson().data.value, 'text');
    for (const kind of kinds) {
      const evidence = kubernetesSchemaEvidence(version, kind);
      assert.equal(evidence.version, version);
      assert.equal(evidence.kind, kind);
      assert.match(evidence.sourceDigest, /^sha256:[a-f0-9]{64}$/);
      assert.match(evidence.schemaDigest, /^sha256:[a-f0-9]{64}$/);
      assert.equal(
        evidence.scope,
        [
          'Namespace',
          'ClusterRole',
          'PriorityClass',
          'VolumeAttributesClass',
          'ClusterRoleBinding',
          'StorageClass',
          'IngressClass',
          'RuntimeClass',
        ].includes(kind)
          ? 'Cluster'
          : 'Namespaced',
      );
      assert.ok(Object.isFrozen(evidence));
    }
    assert.deepEqual(await compileCdk8sChart(chart), await compileCdk8sChart(chart));
  }
});
test('closed profiles reject unsupported fields, scope and invalid bytes before construction', () => {
  const chart = new Chart(new App(), 'fixture');
  const metadata = { name: 'fixture' };
  for (const [factory, props] of [
    [createConfigMap, { metadata, data: { x: 1 } }],
    [createConfigMap, { metadata, data: { x: 'a' }, binaryData: { x: 'YQ==' } }],
    [createConfigMap, { metadata, binaryData: { x: 'not-base64' } }],
    [createConfigMap, { metadata: { ...metadata, uid: 'server-owned' } }],
    [createSecret, { metadata, data: { x: 'YQ' } }],
    [createServiceAccount, { metadata, imagePullSecrets: [{}] }],
    [createServiceAccount, { metadata, secrets: [{ name: 'secret' }] }],
    [createNamespace, { metadata: { ...metadata, namespace: 'other' } }],
  ] as const) {
    assert.throws(
      () => Reflect.apply(factory, undefined, ['1.37.0', chart, 'invalid', props]),
      TimonelError,
    );
  }
  assert.throws(
    () => Reflect.apply(createConfigMap, undefined, ['1.33.0', chart, 'invalid', { metadata }]),
    TimonelError,
  );
  assert.equal(chart.node.children.length, 0);
});
test('registered resource version must match the explicit compilation profile', async () => {
  const chart = new Chart(new App(), 'fixture');
  createConfigMap('1.34.0', chart, 'config', { metadata: { name: 'config' } });
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fixture', version: '1.0.0' },
  });
  const components = [new Component({ id: 'fixture', chart: definition, resources: chart })];
  await assert.rejects(
    compile(definition, {
      components,
      capabilities: new CapabilityProfile({ kubeVersion: '1.37.0' }),
    }),
    TimonelError,
  );
  assert.ok(
    (
      await compile(definition, {
        components,
        capabilities: new CapabilityProfile({ kubeVersion: '1.34.0' }),
      })
    ).files.length,
  );
});

test('OpenAPI inventory distinguishes removed API versions and non-declarative envelopes', async () => {
  for (const version of versions) {
    assert.equal(
      kubernetesApiAvailable(version, 'storage.k8s.io/v1', 'VolumeAttributesClass'),
      true,
    );
    assert.equal(kubernetesApiAvailable(version, 'authentication.k8s.io/v1', 'TokenReview'), false);
    assert.equal(kubernetesApiAvailable(version, 'v1', 'ConfigMapList'), false);
  }
  assert.equal(
    kubernetesApiAvailable('1.34.0', 'storage.k8s.io/v1alpha1', 'VolumeAttributesClass'),
    true,
  );
  assert.equal(
    kubernetesApiAvailable('1.35.0', 'storage.k8s.io/v1alpha1', 'VolumeAttributesClass'),
    false,
  );
  assert.equal(
    kubernetesApiAvailable('1.36.0', 'storage.k8s.io/v1beta1', 'VolumeAttributesClass'),
    true,
  );
  assert.equal(
    kubernetesApiAvailable('1.37.0', 'storage.k8s.io/v1beta1', 'VolumeAttributesClass'),
    false,
  );
  for (const [Resource, present, absent] of [
    [KubeVolumeAttributesClassV1Alpha1, '1.34.0', '1.35.0'],
    [KubeVolumeAttributesClassV1Beta1, '1.36.0', '1.37.0'],
  ] as const) {
    const chart = new Chart(new App(), 'fixture');
    new Resource(chart, 'volume', {
      metadata: { name: 'volume' },
      driverName: 'test.csi.example',
      parameters: { tier: 'gold' },
    });
    const definition = new ChartDefinition({
      kind: 'application',
      metadata: { name: 'fixture', version: '1.0.0' },
    });
    const components = [new Component({ id: 'fixture', chart: definition, resources: chart })];
    const run = (kubeVersion: string) =>
      compile(definition, { components, capabilities: new CapabilityProfile({ kubeVersion }) });
    assert.ok((await run(present)).files.length);
    await assert.rejects(run(absent), TimonelError);
  }
});

test('extended closed profiles reject invalid RBAC, priority and storage data', () => {
  const chart = new Chart(new App(), 'fixture');
  const metadata = { name: 'fixture' };
  for (const [factory, props] of [
    [createRole, { metadata, rules: [{ nonResourceURLs: ['/healthz'], verbs: ['get'] }] }],
    [
      createClusterRole,
      { metadata, rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: [] }] },
    ],
    [createPriorityClass, { metadata, value: 1000000001 }],
    [createPriorityClass, { metadata, value: -2147483649 }],
    [createPriorityClass, { metadata, value: 100, preemptionPolicy: 'unknown' }],
    [createVolumeAttributesClass, { metadata, driverName: '', parameters: { tier: 'gold' } }],
    [createVolumeAttributesClass, { metadata, driverName: 'test.csi.example', parameters: {} }],
  ] as const)
    assert.throws(
      () => Reflect.apply(factory, undefined, ['1.37.0', chart, 'invalid', props]),
      TimonelError,
    );
  assert.equal(chart.node.children.length, 0);
});

test('five extended profiles reject malformed inputs across the four pinned contracts', () => {
  const metadata = { name: 'fixture' };
  const group = 'rbac.authorization.k8s.io';
  const roleRef = { apiGroup: group, kind: 'Role', name: 'role' };
  const clusterRef = { ...roleRef, kind: 'ClusterRole' };
  const spec = { controller: 'test.example/ingress' };
  const negative = [
    [createRoleBinding, { metadata, roleRef: { ...roleRef, apiGroup: 'other' } }],
    [createRoleBinding, { metadata, roleRef: { ...roleRef, kind: 'Pod' } }],
    [createRoleBinding, { metadata, roleRef: { ...roleRef, name: '../bad' } }],
    ...['.', '..', 'a/b', 'a%b', 'bad\u0001', 'bad\n', 'bad\u007f'].map(
      (name) => [createRoleBinding, { metadata, roleRef: { ...roleRef, name } }] as const,
    ),
    [
      createRoleBinding,
      { metadata, roleRef, subjects: [{ kind: 'ServiceAccount', name: 'sa', apiGroup: group }] },
    ],
    [
      createRoleBinding,
      {
        metadata,
        roleRef,
        subjects: [{ kind: 'Group', name: 'group', apiGroup: group, namespace: 'ns' }],
      },
    ],
    [createClusterRoleBinding, { metadata, roleRef }],
    [
      createClusterRoleBinding,
      { metadata, roleRef: clusterRef, subjects: [{ kind: 'ServiceAccount', name: 'sa' }] },
    ],
    [createClusterRoleBinding, { metadata: { ...metadata, namespace: 'ns' }, roleRef: clusterRef }],
    [createStorageClass, { metadata, provisioner: '' }],
    [createStorageClass, { metadata, provisioner: 'test.csi.example', reclaimPolicy: 'Recycle' }],
    [
      createStorageClass,
      { metadata, provisioner: 'test.csi.example', volumeBindingMode: 'Unknown' },
    ],
    [
      createStorageClass,
      { metadata, provisioner: 'test.csi.example', parameters: { '': 'invalid' } },
    ],
    [
      createStorageClass,
      {
        metadata,
        provisioner: 'test.csi.example',
        parameters: Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['p' + i, 'v'])),
      },
    ],
    [
      createStorageClass,
      { metadata, provisioner: 'test.csi.example', parameters: { key: 'a'.repeat(256 * 1024) } },
    ],
    [
      createStorageClass,
      {
        metadata,
        provisioner: 'test.csi.example',
        allowedTopologies: [{ matchLabelExpressions: [{ key: 'zone', values: [] }] }],
      },
    ],
    [
      createStorageClass,
      {
        metadata,
        provisioner: 'test.csi.example',
        allowedTopologies: [{ matchLabelExpressions: [{ key: 'zone', values: ['a', 'a'] }] }],
      },
    ],
    [createIngressClass, { metadata, spec: { controller: 'https://test.example/controller' } }],
    [createIngressClass, { metadata, spec: { controller: 'controller' } }],
    [
      createIngressClass,
      {
        metadata,
        spec: { ...spec, parameters: { kind: 'ConfigMap', name: 'config', scope: 'Namespace' } },
      },
    ],
    [
      createIngressClass,
      {
        metadata,
        spec: {
          ...spec,
          parameters: { kind: 'ConfigMap', name: 'config', scope: 'Cluster', namespace: 'ns' },
        },
      },
    ],
    [createRuntimeClass, { metadata, handler: 'Bad_Handler' }],
    [
      createRuntimeClass,
      { metadata, handler: 'runc', scheduling: { nodeSelector: { 'invalid key': 'linux' } } },
    ],
    [createRuntimeClass, { metadata, handler: 'runc', overhead: { podFixed: { cpu: '10m' } } }],
    [
      createRuntimeClass,
      { metadata, handler: 'runc', scheduling: { tolerations: [{ key: 'test' }] } },
    ],
  ] as const;
  for (const version of versions) {
    const chart = new Chart(new App(), 'negative');
    for (const [factory, props] of negative)
      assert.throws(
        () => Reflect.apply(factory, undefined, [version, chart, 'invalid', props]),
        TimonelError,
      );
    assert.equal(chart.node.children.length, 0);
  }
});

test('versioned profiles reject prototype map keys and invalid metadata before synthesis', () => {
  for (const version of versions) {
    const chart = new Chart(new App(), 'fixture');
    assert.throws(
      () =>
        createVolumeAttributesClass(version, chart, 'volume', {
          metadata: { name: 'volume' },
          driverName: 'test.csi.example',
          parameters: { ['__proto__']: 'value', tier: 'gold' },
        }),
      TimonelError,
    );
    for (const metadata of [
      { name: 'config', labels: { 'invalid key': 'value' } },
      { name: 'config', labels: { valid: 'invalid value' } },
      { name: 'config', annotations: { 'invalid key': 'value' } },
      { name: 'config', annotations: { valid: 'a'.repeat(256 * 1024) } },
    ])
      assert.throws(() => createConfigMap(version, chart, 'config', { metadata }), TimonelError);
    assert.equal(chart.node.children.length, 0);
  }
});

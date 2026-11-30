import { App, Chart } from 'cdk8s';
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
  type KubernetesVersion,
  type KubernetesResourceProps,
} from 'timonel';

const chart = new Chart(new App(), 'coverage');
const versions = [
  '1.34.0',
  '1.35.0',
  '1.36.0',
  '1.37.0',
] as const satisfies readonly KubernetesVersion[];
for (const version of versions) {
  createConfigMap(version, chart, 'config', {
    metadata: { name: 'config' },
    data: { key: 'value' },
  });
  createSecret(version, chart, 'secret', { metadata: { name: 'secret' }, data: { key: 'YQ==' } });
  createServiceAccount(version, chart, 'account', {
    metadata: { name: 'account' },
    imagePullSecrets: [{ name: 'secret' }],
  });
  createNamespace(version, chart, 'namespace', { metadata: { name: 'fixture' } });
}
const props: KubernetesResourceProps<'1.37.0', 'ConfigMap'> = {
  metadata: { name: 'fixture' },
  immutable: false,
};
void props;
// @ts-expect-error Unsupported exact release.
createConfigMap('1.33.0', chart, 'old', { metadata: { name: 'old' } });
// @ts-expect-error ConfigMap data values must be strings.
createConfigMap('1.34.0', chart, 'wrong', { metadata: { name: 'wrong' }, data: { key: 1 } });
// @ts-expect-error Explicit name is required.
createSecret('1.35.0', chart, 'wrong', { metadata: {} });
// @ts-expect-error Server-owned metadata is excluded.
createSecret('1.36.0', chart, 'wrong', { metadata: { name: 'wrong', uid: 'uid' } });
// @ts-expect-error Namespace is cluster-scoped.
createNamespace('1.37.0', chart, 'wrong', { metadata: { name: 'wrong', namespace: 'other' } });
createServiceAccount('1.37.0', chart, 'wrong', {
  metadata: { name: 'wrong' },
  // @ts-expect-error ServiceAccount secret references are excluded from this profile.

  secrets: [{ name: 'secret' }],
});

createRole('1.34.0', chart, 'role', {
  metadata: { name: 'role' },
  rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }],
});
createClusterRole('1.35.0', chart, 'cluster-role', {
  metadata: { name: 'cluster-role' },
  rules: [{ nonResourceURLs: ['/healthz'], verbs: ['get'] }],
});
createPriorityClass('1.36.0', chart, 'priority', { metadata: { name: 'priority' }, value: 100 });
createVolumeAttributesClass('1.37.0', chart, 'volume', {
  metadata: { name: 'volume' },
  driverName: 'test.csi.example',
  parameters: { tier: 'gold' },
});
// @ts-expect-error PriorityClass requires an explicit numeric value.
createPriorityClass('1.37.0', chart, 'wrong', { metadata: { name: 'wrong' } });
// @ts-expect-error VolumeAttributesClass driverName is required.
createVolumeAttributesClass('1.37.0', chart, 'wrong', { metadata: { name: 'wrong' } });
// @ts-expect-error Rule verbs must be strings.
createRole('1.37.0', chart, 'wrong', { metadata: { name: 'wrong' }, rules: [{ verbs: [1] }] });
// @ts-expect-error Cluster-scoped role cannot author a namespace.
createClusterRole('1.37.0', chart, 'wrong', { metadata: { name: 'wrong', namespace: 'other' } });

for (const version of versions) {
  const metadata = { name: 'fixture' };
  createRoleBinding(version, chart, 'binding', {
    metadata,
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'role' },
  });
  createClusterRoleBinding(version, chart, 'cluster-binding', {
    metadata,
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'role' },
  });
  createStorageClass(version, chart, 'storage', {
    metadata,
    provisioner: 'test.csi.example',
    volumeBindingMode: 'Immediate',
  });
  createIngressClass(version, chart, 'ingress', {
    metadata,
    spec: { controller: 'test.example/ingress' },
  });
  createRuntimeClass(version, chart, 'runtime', {
    metadata,
    handler: 'runc',
    scheduling: { nodeSelector: { 'kubernetes.io/os': 'linux' } },
  });
}
const metadata = { name: 'fixture' };
// @ts-expect-error roleRef is required.
createRoleBinding('1.37.0', chart, 'wrong', { metadata });
createClusterRoleBinding('1.37.0', chart, 'wrong', {
  metadata,
  // @ts-expect-error ClusterRoleBinding cannot reference a namespaced Role.
  roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'role' },
});
createStorageClass('1.37.0', chart, 'wrong', {
  metadata,
  provisioner: 'test.csi.example',
  // @ts-expect-error StorageClass does not support Recycle.
  reclaimPolicy: 'Recycle',
});
// @ts-expect-error IngressClass requires controller.
createIngressClass('1.37.0', chart, 'wrong', { metadata, spec: {} });
// @ts-expect-error RuntimeClass requires handler.
createRuntimeClass('1.37.0', chart, 'wrong', { metadata });
createRuntimeClass('1.37.0', chart, 'wrong', {
  metadata,
  handler: 'runc',
  // @ts-expect-error RuntimeClass overhead is outside the current schema subset.
  overhead: { podFixed: { cpu: '10m' } },
});

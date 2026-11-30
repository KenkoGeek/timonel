import {
  KubeConfigMap,
  KubeSecret,
  KubeServiceAccount,
  KubeNamespace,
  KubeRole,
  KubeClusterRole,
  KubePriorityClass,
  KubeVolumeAttributesClass,
  KubeRoleBinding,
  KubeClusterRoleBinding,
  KubeStorageClass,
  KubeIngressClass,
  KubeRuntimeClass,
} from '../cdk8s/compat/index.js';
import type { Construct } from 'constructs';
import {
  registerKubernetesResource,
  validateKubernetesAuthor,
  type KubernetesResourceProps,
  type KubernetesVersion,
} from './schema.js';

/** Construct a ConfigMap using the selected pinned version's closed authoring schema. */
export function createConfigMap<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'ConfigMap'>,
): KubeConfigMap {
  validateKubernetesAuthor(version, 'ConfigMap', props);
  const result = new KubeConfigMap(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'ConfigMap');
  return result;
}
/** Construct a Secret using the selected version's closed schema and canonical base64 checks. */
export function createSecret<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'Secret'>,
): KubeSecret {
  validateKubernetesAuthor(version, 'Secret', props);
  const result = new KubeSecret(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'Secret');
  return result;
}
/** Construct a ServiceAccount with explicitly typed image-pull references. */
export function createServiceAccount<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'ServiceAccount'>,
): KubeServiceAccount {
  validateKubernetesAuthor(version, 'ServiceAccount', props);
  const result = new KubeServiceAccount(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'ServiceAccount');
  return result;
}
/** Construct a cluster-scoped Namespace with explicitly authored metadata. */
export function createNamespace<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'Namespace'>,
): KubeNamespace {
  validateKubernetesAuthor(version, 'Namespace', props);
  const result = new KubeNamespace(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'Namespace');
  return result;
}

/** Construct a schema-backed Role using an exact pinned Kubernetes release. */
export function createRole<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'Role'>,
): KubeRole {
  validateKubernetesAuthor(version, 'Role', props);
  const { rules, ...other } = structuredClone(props);
  // Kubernetes spells this field nonResourceURLs; the pinned cdk8s
  // binding expects nonResourceUrLs. Preserve it explicitly.
  const mapped = rules?.map(({ nonResourceURLs, ...rule }) => ({
    ...rule,
    ...(nonResourceURLs === undefined ? {} : { nonResourceUrLs: nonResourceURLs }),
  }));
  const result = new KubeRole(scope, id, {
    ...other,
    ...(mapped === undefined ? {} : { rules: mapped }),
  });
  registerKubernetesResource(result, version, 'Role');
  return result;
}

/** Construct a schema-backed ClusterRole using an exact pinned Kubernetes release. */
export function createClusterRole<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'ClusterRole'>,
): KubeClusterRole {
  validateKubernetesAuthor(version, 'ClusterRole', props);
  const { rules, ...other } = structuredClone(props);
  // Kubernetes spells this field nonResourceURLs; the pinned cdk8s
  // binding expects nonResourceUrLs. Preserve it explicitly.
  const mapped = rules?.map(({ nonResourceURLs, ...rule }) => ({
    ...rule,
    ...(nonResourceURLs === undefined ? {} : { nonResourceUrLs: nonResourceURLs }),
  }));
  const result = new KubeClusterRole(scope, id, {
    ...other,
    ...(mapped === undefined ? {} : { rules: mapped }),
  });
  registerKubernetesResource(result, version, 'ClusterRole');
  return result;
}

/** Construct a schema-backed PriorityClass using an exact pinned Kubernetes release. */
export function createPriorityClass<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'PriorityClass'>,
): KubePriorityClass {
  validateKubernetesAuthor(version, 'PriorityClass', props);
  const result = new KubePriorityClass(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'PriorityClass');
  return result;
}

/** Construct a schema-backed VolumeAttributesClass using an exact pinned Kubernetes release. */
export function createVolumeAttributesClass<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'VolumeAttributesClass'>,
): KubeVolumeAttributesClass {
  validateKubernetesAuthor(version, 'VolumeAttributesClass', props);
  const result = new KubeVolumeAttributesClass(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'VolumeAttributesClass');
  return result;
}

/** Construct a schema-backed RoleBinding using an exact pinned Kubernetes release. */
export function createRoleBinding<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'RoleBinding'>,
): KubeRoleBinding {
  validateKubernetesAuthor(version, 'RoleBinding', props);
  const result = new KubeRoleBinding(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'RoleBinding');
  return result;
}

/** Construct a schema-backed ClusterRoleBinding using an exact pinned Kubernetes release. */
export function createClusterRoleBinding<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'ClusterRoleBinding'>,
): KubeClusterRoleBinding {
  validateKubernetesAuthor(version, 'ClusterRoleBinding', props);
  const result = new KubeClusterRoleBinding(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'ClusterRoleBinding');
  return result;
}

/** Construct a schema-backed StorageClass using an exact pinned Kubernetes release. */
export function createStorageClass<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'StorageClass'>,
): KubeStorageClass {
  validateKubernetesAuthor(version, 'StorageClass', props);
  const result = new KubeStorageClass(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'StorageClass');
  return result;
}

/** Construct a schema-backed IngressClass using an exact pinned Kubernetes release. */
export function createIngressClass<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'IngressClass'>,
): KubeIngressClass {
  validateKubernetesAuthor(version, 'IngressClass', props);
  const result = new KubeIngressClass(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'IngressClass');
  return result;
}

/** Construct a schema-backed RuntimeClass using an exact pinned Kubernetes release. */
export function createRuntimeClass<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: KubernetesResourceProps<NoInfer<V>, 'RuntimeClass'>,
): KubeRuntimeClass {
  validateKubernetesAuthor(version, 'RuntimeClass', props);
  const result = new KubeRuntimeClass(scope, id, structuredClone(props));
  registerKubernetesResource(result, version, 'RuntimeClass');
  return result;
}

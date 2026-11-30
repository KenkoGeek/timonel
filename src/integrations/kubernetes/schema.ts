import type { ApiObject } from 'cdk8s';
import { canonicalJson, sha256, type ContentDigest } from '../../compiler/digest.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import type { CapabilityProfile } from '../../contracts/capabilities.js';
import { ValueSchema } from '../../type-system/schema.js';
import { evaluateValues } from '../../type-system/validation-core.js';
import { snapshotValidationInput } from '../../type-system/validation-input.js';
import { schemaRecord } from '../../type-system/schema-document.js';
import type { SchemaData } from '../../type-system/schema-model.js';
import * as v134 from './generated/v1_34_0.js';
import * as v135 from './generated/v1_35_0.js';
import * as v136 from './generated/v1_36_0.js';
import * as v137 from './generated/v1_37_0.js';
import { available } from './generated/availability.js';
import { assertExtendedRefinements } from './refinements.js';
import { assertWorkloadRefinements, metadataMaps } from './workload-refinements.js';
import { assertAdditionalRefinements } from './additional-refinements.js';

const profiles = {
  '1.34.0': v134.schemas,
  '1.35.0': v135.schemas,
  '1.36.0': v136.schemas,
  '1.37.0': v137.schemas,
} as const;

/** Exact upstream releases represented by pinned source documents. */
export type KubernetesVersion = keyof typeof profiles;
/** Built-in kinds currently covered by the restricted authoring profile. */
export type SchemaBackedKind = keyof typeof v134.schemas;
/** Static resource schema provenance, not live API-server discovery. */
export interface KubernetesSchemaEvidence {
  readonly version: KubernetesVersion;
  readonly apiVersion: string;
  readonly kind: SchemaBackedKind;
  readonly scope: 'Namespaced' | 'Cluster';
  readonly resource: string;
  readonly sourceCommit: string;
  readonly sourceDigest: ContentDigest;
  readonly schemaDigest: ContentDigest;
}

type PropsByVersion = {
  '1.34.0': {
    ConfigMap: v134.ConfigMapProps;
    Secret: v134.SecretProps;
    ServiceAccount: v134.ServiceAccountProps;
    Namespace: v134.NamespaceProps;
    Role: v134.RoleProps;
    ClusterRole: v134.ClusterRoleProps;
    PriorityClass: v134.PriorityClassProps;
    VolumeAttributesClass: v134.VolumeAttributesClassProps;
    RoleBinding: v134.RoleBindingProps;
    ClusterRoleBinding: v134.ClusterRoleBindingProps;
    StorageClass: v134.StorageClassProps;
    IngressClass: v134.IngressClassProps;
    RuntimeClass: v134.RuntimeClassProps;
    Pod: v134.PodProps;
    Deployment: v134.DeploymentProps;
    Job: v134.JobProps;
    Service: v134.ServiceProps;
    NetworkPolicy: v134.NetworkPolicyProps;
    HorizontalPodAutoscaler: v134.HorizontalPodAutoscalerProps;
    ValidatingAdmissionPolicy: v134.ValidatingAdmissionPolicyProps;
    ValidatingAdmissionPolicyBinding: v134.ValidatingAdmissionPolicyBindingProps;
    StatefulSet: v134.StatefulSetProps;
    DaemonSet: v134.DaemonSetProps;
    CronJob: v134.CronJobProps;
    Ingress: v134.IngressProps;
    PersistentVolumeClaim: v134.PersistentVolumeClaimProps;
    PodDisruptionBudget: v134.PodDisruptionBudgetProps;
  };
  '1.35.0': {
    ConfigMap: v135.ConfigMapProps;
    Secret: v135.SecretProps;
    ServiceAccount: v135.ServiceAccountProps;
    Namespace: v135.NamespaceProps;
    Role: v135.RoleProps;
    ClusterRole: v135.ClusterRoleProps;
    PriorityClass: v135.PriorityClassProps;
    VolumeAttributesClass: v135.VolumeAttributesClassProps;
    RoleBinding: v135.RoleBindingProps;
    ClusterRoleBinding: v135.ClusterRoleBindingProps;
    StorageClass: v135.StorageClassProps;
    IngressClass: v135.IngressClassProps;
    RuntimeClass: v135.RuntimeClassProps;
    Pod: v135.PodProps;
    Deployment: v135.DeploymentProps;
    Job: v135.JobProps;
    Service: v135.ServiceProps;
    NetworkPolicy: v135.NetworkPolicyProps;
    HorizontalPodAutoscaler: v135.HorizontalPodAutoscalerProps;
    ValidatingAdmissionPolicy: v135.ValidatingAdmissionPolicyProps;
    ValidatingAdmissionPolicyBinding: v135.ValidatingAdmissionPolicyBindingProps;
    StatefulSet: v135.StatefulSetProps;
    DaemonSet: v135.DaemonSetProps;
    CronJob: v135.CronJobProps;
    Ingress: v135.IngressProps;
    PersistentVolumeClaim: v135.PersistentVolumeClaimProps;
    PodDisruptionBudget: v135.PodDisruptionBudgetProps;
  };
  '1.36.0': {
    ConfigMap: v136.ConfigMapProps;
    Secret: v136.SecretProps;
    ServiceAccount: v136.ServiceAccountProps;
    Namespace: v136.NamespaceProps;
    Role: v136.RoleProps;
    ClusterRole: v136.ClusterRoleProps;
    PriorityClass: v136.PriorityClassProps;
    VolumeAttributesClass: v136.VolumeAttributesClassProps;
    RoleBinding: v136.RoleBindingProps;
    ClusterRoleBinding: v136.ClusterRoleBindingProps;
    StorageClass: v136.StorageClassProps;
    IngressClass: v136.IngressClassProps;
    RuntimeClass: v136.RuntimeClassProps;
    Pod: v136.PodProps;
    Deployment: v136.DeploymentProps;
    Job: v136.JobProps;
    Service: v136.ServiceProps;
    NetworkPolicy: v136.NetworkPolicyProps;
    HorizontalPodAutoscaler: v136.HorizontalPodAutoscalerProps;
    ValidatingAdmissionPolicy: v136.ValidatingAdmissionPolicyProps;
    ValidatingAdmissionPolicyBinding: v136.ValidatingAdmissionPolicyBindingProps;
    StatefulSet: v136.StatefulSetProps;
    DaemonSet: v136.DaemonSetProps;
    CronJob: v136.CronJobProps;
    Ingress: v136.IngressProps;
    PersistentVolumeClaim: v136.PersistentVolumeClaimProps;
    PodDisruptionBudget: v136.PodDisruptionBudgetProps;
  };
  '1.37.0': {
    ConfigMap: v137.ConfigMapProps;
    Secret: v137.SecretProps;
    ServiceAccount: v137.ServiceAccountProps;
    Namespace: v137.NamespaceProps;
    Role: v137.RoleProps;
    ClusterRole: v137.ClusterRoleProps;
    PriorityClass: v137.PriorityClassProps;
    VolumeAttributesClass: v137.VolumeAttributesClassProps;
    RoleBinding: v137.RoleBindingProps;
    ClusterRoleBinding: v137.ClusterRoleBindingProps;
    StorageClass: v137.StorageClassProps;
    IngressClass: v137.IngressClassProps;
    RuntimeClass: v137.RuntimeClassProps;
    Pod: v137.PodProps;
    Deployment: v137.DeploymentProps;
    Job: v137.JobProps;
    Service: v137.ServiceProps;
    NetworkPolicy: v137.NetworkPolicyProps;
    HorizontalPodAutoscaler: v137.HorizontalPodAutoscalerProps;
    ValidatingAdmissionPolicy: v137.ValidatingAdmissionPolicyProps;
    ValidatingAdmissionPolicyBinding: v137.ValidatingAdmissionPolicyBindingProps;
    StatefulSet: v137.StatefulSetProps;
    DaemonSet: v137.DaemonSetProps;
    CronJob: v137.CronJobProps;
    Ingress: v137.IngressProps;
    PersistentVolumeClaim: v137.PersistentVolumeClaimProps;
    PodDisruptionBudget: v137.PodDisruptionBudgetProps;
  };
};

/** Generated constructor props indexed by Kubernetes version and kind. */
export type KubernetesResourceProps<
  V extends KubernetesVersion,
  K extends SchemaBackedKind,
> = PropsByVersion[V][K];

interface Profile {
  readonly evidence: KubernetesSchemaEvidence;
  readonly author: ValueSchema;
  readonly manifest: ValueSchema;
}
const cache = new Map<string, Profile>();
const registered = new WeakMap<ApiObject, Profile>();

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function getProfile(version: KubernetesVersion, kind: SchemaBackedKind): Profile {
  if (
    typeof version !== 'string' ||
    !Object.hasOwn(profiles, version) ||
    typeof kind !== 'string' ||
    !Object.hasOwn(profiles[version], kind)
  )
    invalid();
  const key = version + '/' + kind;
  const previous = cache.get(key);
  if (previous) return previous;
  const source = profiles[version][kind];
  const authorBytes = canonicalJson(source.author);
  const manifestBytes = canonicalJson(source.manifest);
  if (sha256(manifestBytes) !== source.evidence.schemaDigest) invalid();
  const author = ValueSchema.read(Buffer.from(authorBytes));
  const manifest = ValueSchema.read(Buffer.from(manifestBytes));
  if (!author.complete || !manifest.complete) invalid();
  const evidence: KubernetesSchemaEvidence = Object.freeze({ ...source.evidence });
  const result = Object.freeze({ author, manifest, evidence });
  cache.set(key, result);
  return result;
}

/** Return the admitted, exact-version schema identity and source provenance. */
export function kubernetesSchemaEvidence(
  version: KubernetesVersion,
  kind: SchemaBackedKind,
): KubernetesSchemaEvidence {
  return getProfile(version, kind).evidence;
}

function dnsName(value: SchemaData | undefined, max: number): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value
      .split('.')
      .every((label) => label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
  );
}
function namespaceName(value: SchemaData | undefined): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)
  );
}
function checkMap(value: SchemaData | undefined, base64: boolean): void {
  if (value === undefined) return;
  if (!schemaRecord(value)) invalid();
  for (const [key, text] of Object.entries(value)) {
    if (
      key.length < 1 ||
      key.length > 253 ||
      !/^[A-Za-z0-9._-]+$/.test(key) ||
      key === '__proto__' ||
      typeof text !== 'string'
    )
      invalid();
    if (base64 && Buffer.from(text, 'base64').toString('base64') !== text) invalid();
  }
}
function rejectPrototypeKeys(value: SchemaData): void {
  if (Array.isArray(value)) {
    for (const item of value) rejectPrototypeKeys(item);
  } else if (schemaRecord(value)) {
    if (Object.hasOwn(value, '__proto__')) invalid();
    for (const child of Object.values(value)) rejectPrototypeKeys(child);
  }
}
function checkRefinements(kind: SchemaBackedKind, value: SchemaData): void {
  if (!schemaRecord(value) || !schemaRecord(value.metadata)) invalid();
  const metadata = value.metadata;
  if (
    !dnsName(metadata.name, 253) ||
    (kind === 'Namespace' && !namespaceName(metadata.name)) ||
    (metadata.namespace !== undefined && !namespaceName(metadata.namespace))
  )
    invalid();
  // The pinned binding can silently discard prototype-named map entries.
  // Reject them anywhere in a bounded, already snapshotted profile.
  rejectPrototypeKeys(value);
  metadataMaps(metadata);
  if (kind === 'ConfigMap') {
    checkMap(value.data, false);
    checkMap(value.binaryData, true);
    const data = value.data;
    const binary = value.binaryData;
    if (
      schemaRecord(data) &&
      schemaRecord(binary) &&
      Object.keys(binary).some((key) => Object.hasOwn(data, key))
    )
      invalid();
  } else if (kind === 'Secret') {
    checkMap(value.data, true);
    checkMap(value.stringData, false);
  } else if (kind === 'Role' || kind === 'ClusterRole') {
    if (Array.isArray(value.rules))
      for (const rule of value.rules) {
        if (!schemaRecord(rule) || !Array.isArray(rule.verbs) || rule.verbs.length === 0) invalid();
        const nonResource = Array.isArray(rule.nonResourceURLs) && rule.nonResourceURLs.length > 0;
        if (nonResource) {
          if (
            kind === 'Role' ||
            rule.apiGroups !== undefined ||
            rule.resources !== undefined ||
            rule.resourceNames !== undefined
          )
            invalid();
        } else if (
          !Array.isArray(rule.apiGroups) ||
          rule.apiGroups.length === 0 ||
          !Array.isArray(rule.resources) ||
          rule.resources.length === 0
        )
          invalid();
      }
  } else if (kind === 'PriorityClass') {
    if (
      value.preemptionPolicy !== undefined &&
      value.preemptionPolicy !== 'Never' &&
      value.preemptionPolicy !== 'PreemptLowerPriority'
    )
      invalid();
    if (typeof value.value === 'number' && value.value > 1000000000) invalid();
    if (typeof metadata.name === 'string' && metadata.name.startsWith('system-')) invalid();
  } else if (kind === 'VolumeAttributesClass') {
    if (
      !dnsName(value.driverName, 63) ||
      !schemaRecord(value.parameters) ||
      Object.keys(value.parameters).length === 0
    )
      invalid();
  } else if (kind === 'ServiceAccount' && Array.isArray(value.imagePullSecrets)) {
    for (const ref of value.imagePullSecrets)
      if (!schemaRecord(ref) || !dnsName(ref.name, 253)) invalid();
  }
  assertExtendedRefinements(kind, value);
  assertWorkloadRefinements(kind, value);
  assertAdditionalRefinements(kind, value);
}

/** @internal Validate bounded authoring data before calling a pinned upstream constructor. */
export function validateKubernetesAuthor(
  version: KubernetesVersion,
  kind: SchemaBackedKind,
  props: unknown,
): void {
  const profile = getProfile(version, kind);
  const data = snapshotValidationInput(props);
  // These compiler-owned generated schemas contain no caller regexes or
  // arbitrary schema keywords; the bounded evaluator is safe synchronously.
  if (evaluateValues(profile.author.root, data).length !== 0) invalid();
  checkRefinements(kind, data);
}

/** @internal Register only exact instances created by the typed factory. */
export function registerKubernetesResource(
  resource: ApiObject,
  version: KubernetesVersion,
  kind: SchemaBackedKind,
): void {
  const profile = getProfile(version, kind);
  if (
    resource.apiVersion !== profile.evidence.apiVersion ||
    resource.kind !== kind ||
    registered.has(resource)
  )
    invalid();
  registered.set(resource, profile);
}

/** @internal Validate compiler-owned metadata and the synthesized resource before emission. */
export function assertKubernetesResource(
  resource: ApiObject,
  manifest: unknown,
  capabilities?: CapabilityProfile,
): void {
  const profile = registered.get(resource);
  if (!profile) return;
  if (capabilities !== undefined && capabilities.kubeVersion !== 'v' + profile.evidence.version)
    invalid();
  const data = snapshotValidationInput(manifest);
  if (evaluateValues(profile.manifest.root, data).length !== 0) invalid();
  checkRefinements(profile.evidence.kind, data);
}

/** Whether an exact-version static OpenAPI snapshot contains a collection
 * POST with named/list GET operations. Not discovery or feature-gate evidence. */
export function kubernetesApiAvailable(
  version: KubernetesVersion,
  apiVersion: string,
  kind: string,
): boolean {
  if (
    typeof version !== 'string' ||
    !Object.hasOwn(available, version) ||
    typeof apiVersion !== 'string' ||
    typeof kind !== 'string'
  )
    invalid();
  const entries: readonly string[] = available[version];
  return entries.includes(apiVersion + '/' + kind);
}

/** @internal Fail closed for absent built-in APIs on an explicitly selected matrix release. */
export function assertBuiltinApiAvailable(
  resource: ApiObject,
  capabilities?: CapabilityProfile,
): void {
  if (capabilities === undefined) return;
  const version = capabilities.kubeVersion.slice(1);
  switch (version) {
    case '1.34.0':
    case '1.35.0':
    case '1.36.0':
    case '1.37.0':
      if (!kubernetesApiAvailable(version, resource.apiVersion, resource.kind)) invalid();
      break;
    default: // Other render profiles are not certified by this inventory.
      break;
  }
}

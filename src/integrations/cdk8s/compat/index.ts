/**
 * Temporary internal compatibility library for cdk8s-plus #8612.
 *
 * Use the pinned, generated Kubernetes bindings without importing the
 * incompatible higher-level declarations. Keep the dependency subpath
 * confined here; remove this bridge after a corrected release passes the
 * strict consumer and real Helm tests.
 */
import {
  KubeDeployment,
  KubeService,
  type Container,
  type ObjectMeta,
  type ServicePort,
} from 'cdk8s-plus-34/lib/imports/k8s.js';
import type { Construct } from 'constructs';
import { TimonelError } from '../../../contracts/diagnostics.js';

// Generated upstream constructs already provide the exact typed Kubernetes
// contracts. No local replacement implementation is needed for these.
export {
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
  KubePod,
  KubeJob,
  KubeDeployment,
  KubeService,
  KubeNetworkPolicy,
  KubeHorizontalPodAutoscalerV2,
  KubeValidatingAdmissionPolicy,
  KubeValidatingAdmissionPolicyBinding,
  KubeStatefulSet,
  KubeDaemonSet,
  KubeCronJob,
  KubeIngress,
  KubePersistentVolumeClaim,
  KubePodDisruptionBudget,
  Quantity,
  IntOrString,
  type PodSpec,
  type NetworkPolicyPort,
} from 'cdk8s-plus-34/lib/imports/k8s.js';

/** @internal Explicit workload inputs for the temporary native bridge. */
export interface WorkloadOptions {
  readonly metadata?: ObjectMeta;
  readonly selector: Readonly<Record<string, string>>;
  readonly replicas?: number;
  readonly containers: readonly Container[];
}

/** @internal Explicit Service inputs. A Service is never created implicitly. */
export interface WorkloadServiceOptions {
  readonly metadata?: ObjectMeta;
  readonly selector: Readonly<Record<string, string>>;
  readonly ports: readonly ServicePort[];
}

function selectorLabels(selector: Readonly<Record<string, string>>): Record<string, string> {
  const entries = Object.entries(selector);
  if (!entries.length || entries.some(([key, value]) => !key || typeof value !== 'string'))
    throw new TimonelError('INVALID_INPUT');
  return Object.fromEntries(entries);
}

/**
 * @internal Create one real generated Deployment in the caller's scope.
 * The explicit selector is also used as the pod template's labels.
 */
export function createWorkload(
  scope: Construct,
  id: string,
  options: WorkloadOptions,
): KubeDeployment {
  const selector = selectorLabels(options.selector);
  if (
    !options.containers.length ||
    (options.replicas !== undefined &&
      (!Number.isSafeInteger(options.replicas) || options.replicas < 0))
  )
    throw new TimonelError('INVALID_INPUT');
  return new KubeDeployment(scope, id, {
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    spec: {
      ...(options.replicas === undefined ? {} : { replicas: options.replicas }),
      selector: { matchLabels: selector },
      template: {
        metadata: { labels: { ...selector } },
        spec: { containers: [...options.containers] },
      },
    },
  });
}

/**
 * @internal Create one real generated Service in the caller's scope.
 * Its selector and ports are explicit; no implicit workload or dependency.
 */
export function createWorkloadService(
  scope: Construct,
  id: string,
  options: WorkloadServiceOptions,
): KubeService {
  const selector = selectorLabels(options.selector);
  if (!options.ports.length) throw new TimonelError('INVALID_INPUT');
  return new KubeService(scope, id, {
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    spec: { selector, ports: [...options.ports] },
  });
}

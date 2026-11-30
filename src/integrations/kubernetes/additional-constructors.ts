import {
  KubeStatefulSet,
  KubeDaemonSet,
  KubeCronJob,
  KubeIngress,
  KubePersistentVolumeClaim,
  KubePodDisruptionBudget,
} from '../cdk8s/compat/index.js';
import type { Construct } from 'constructs';
import {
  validateKubernetesAuthor,
  registerKubernetesResource,
  type KubernetesVersion,
  type KubernetesResourceProps,
  type SchemaBackedKind,
} from './schema.js';
import { podSpec, quantities, intOrString } from './workload-constructors.js';

type Props<K extends SchemaBackedKind, V extends KubernetesVersion> = KubernetesResourceProps<
  NoInfer<V>,
  K
>;

/** Construct a StatefulSet with an explicit service and matching pod selector. */
export function createStatefulSet<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'StatefulSet', V>,
): KubeStatefulSet {
  validateKubernetesAuthor(version, 'StatefulSet', props);
  const { spec, ...rest } = structuredClone(props);
  const resource = new KubeStatefulSet(scope, id, {
    ...rest,
    spec: { ...spec, template: { ...spec.template, spec: podSpec(spec.template.spec) } },
  });
  registerKubernetesResource(resource, version, 'StatefulSet');
  return resource;
}

/** Construct a DaemonSet with an explicit selector and restricted pod template. */
export function createDaemonSet<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'DaemonSet', V>,
): KubeDaemonSet {
  validateKubernetesAuthor(version, 'DaemonSet', props);
  const { spec, ...rest } = structuredClone(props);
  const resource = new KubeDaemonSet(scope, id, {
    ...rest,
    spec: { ...spec, template: { ...spec.template, spec: podSpec(spec.template.spec) } },
  });
  registerKubernetesResource(resource, version, 'DaemonSet');
  return resource;
}

/** Construct a CronJob with an explicit schedule and typed Job template. */
export function createCronJob<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'CronJob', V>,
): KubeCronJob {
  validateKubernetesAuthor(version, 'CronJob', props);
  const { spec, ...rest } = structuredClone(props);
  const job = spec.jobTemplate.spec;
  const resource = new KubeCronJob(scope, id, {
    ...rest,
    spec: {
      ...spec,
      jobTemplate: {
        spec: { ...job, template: { ...job.template, spec: podSpec(job.template.spec) } },
      },
    },
  });
  registerKubernetesResource(resource, version, 'CronJob');
  return resource;
}

/** Construct an Ingress with typed service backends and TLS references. */
export function createIngress<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'Ingress', V>,
): KubeIngress {
  validateKubernetesAuthor(version, 'Ingress', props);
  const resource = new KubeIngress(scope, id, structuredClone(props));
  registerKubernetesResource(resource, version, 'Ingress');
  return resource;
}

/** Construct a PVC using explicit storage quantity strings. */
export function createPersistentVolumeClaim<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'PersistentVolumeClaim', V>,
): KubePersistentVolumeClaim {
  validateKubernetesAuthor(version, 'PersistentVolumeClaim', props);
  const { spec, ...rest } = structuredClone(props);
  const { resources, ...fields } = spec;
  const resource = new KubePersistentVolumeClaim(scope, id, {
    ...rest,
    spec: {
      ...fields,
      resources: {
        requests: quantities(resources.requests),
        ...(resources.limits === undefined ? {} : { limits: quantities(resources.limits) }),
      },
    },
  });
  registerKubernetesResource(resource, version, 'PersistentVolumeClaim');
  return resource;
}

/** Construct a PDB with exactly one integer/percentage availability bound. */
export function createPodDisruptionBudget<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'PodDisruptionBudget', V>,
): KubePodDisruptionBudget {
  validateKubernetesAuthor(version, 'PodDisruptionBudget', props);
  const { spec, ...rest } = structuredClone(props);
  const { minAvailable, maxUnavailable, ...fields } = spec;
  const resource = new KubePodDisruptionBudget(scope, id, {
    ...rest,
    spec: {
      ...fields,
      ...(minAvailable === undefined ? {} : { minAvailable: intOrString(minAvailable) }),
      ...(maxUnavailable === undefined ? {} : { maxUnavailable: intOrString(maxUnavailable) }),
    },
  });
  registerKubernetesResource(resource, version, 'PodDisruptionBudget');
  return resource;
}

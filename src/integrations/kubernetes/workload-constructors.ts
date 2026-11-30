import {
  KubePod,
  KubeDeployment,
  KubeJob,
  KubeService,
  KubeNetworkPolicy,
  KubeHorizontalPodAutoscalerV2,
  KubeValidatingAdmissionPolicy,
  KubeValidatingAdmissionPolicyBinding,
  Quantity,
  IntOrString,
  type PodSpec,
  type NetworkPolicyPort,
} from '../cdk8s/compat/index.js';
import type { Construct } from 'constructs';
import {
  validateKubernetesAuthor,
  registerKubernetesResource,
  type KubernetesVersion,
  type KubernetesResourceProps,
} from './schema.js';

type Props<
  K extends Parameters<typeof registerKubernetesResource>[2],
  V extends KubernetesVersion,
> = KubernetesResourceProps<NoInfer<V>, K>;
type AuthoredPodSpec = KubernetesResourceProps<KubernetesVersion, 'Pod'>['spec'];
/** @internal Shared pinned-binding conversion. */
export function quantities(values: Readonly<Record<string, string>>): Record<string, Quantity> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, Quantity.fromString(value)]),
  );
}
/** @internal Shared pinned-binding conversion. */
export function podSpec(input: AuthoredPodSpec): PodSpec {
  const { containers, ...rest } = input;
  return {
    ...rest,
    containers: containers.map(({ resources, ...container }) => ({
      ...container,
      ...(resources === undefined
        ? {}
        : {
            resources: {
              ...(resources.requests === undefined
                ? {}
                : { requests: quantities(resources.requests) }),
              ...(resources.limits === undefined ? {} : { limits: quantities(resources.limits) }),
            },
          }),
    })),
  };
}
/** @internal Shared pinned-binding conversion. */
export function intOrString(value: number | string): IntOrString {
  return typeof value === 'number' ? IntOrString.fromNumber(value) : IntOrString.fromString(value);
}
function networkPort(input: {
  readonly port?: number | string;
  readonly endPort?: number;
  readonly protocol?: string;
}): NetworkPolicyPort {
  const { port, ...rest } = input;
  return { ...rest, ...(port === undefined ? {} : { port: intOrString(port) }) };
}

/** Create a Pod from the restricted versioned OpenAPI authoring profile. */
export function createPod<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'Pod', V>,
): KubePod {
  validateKubernetesAuthor(version, 'Pod', props);
  const { spec, ...rest } = structuredClone(props);
  const resource = new KubePod(scope, id, { ...rest, spec: podSpec(spec) });
  registerKubernetesResource(resource, version, 'Pod');
  return resource;
}
/** Create a Deployment with explicit selector and typed pod template. */
export function createDeployment<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'Deployment', V>,
): KubeDeployment {
  validateKubernetesAuthor(version, 'Deployment', props);
  const { spec, ...rest } = structuredClone(props);
  const resource = new KubeDeployment(scope, id, {
    ...rest,
    spec: { ...spec, template: { ...spec.template, spec: podSpec(spec.template.spec) } },
  });
  registerKubernetesResource(resource, version, 'Deployment');
  return resource;
}
/** Create a Job with explicitly selected pod restart semantics. */
export function createJob<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'Job', V>,
): KubeJob {
  validateKubernetesAuthor(version, 'Job', props);
  const { spec, ...rest } = structuredClone(props);
  const resource = new KubeJob(scope, id, {
    ...rest,
    spec: { ...spec, template: { ...spec.template, spec: podSpec(spec.template.spec) } },
  });
  registerKubernetesResource(resource, version, 'Job');
  return resource;
}
/** Create a ClusterIP Service, mapping native integer/string target ports to cdk8s. */
export function createService<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'Service', V>,
): KubeService {
  validateKubernetesAuthor(version, 'Service', props);
  const { spec, ...rest } = structuredClone(props);
  const { ports, clusterIP, ...fields } = spec;
  const resource = new KubeService(scope, id, {
    ...rest,
    spec: {
      ...fields,
      ...(clusterIP === undefined ? {} : { clusterIp: clusterIP }),
      ports: ports.map(({ targetPort, ...port }) => ({
        ...port,
        ...(targetPort === undefined ? {} : { targetPort: intOrString(targetPort) }),
      })),
    },
  });
  registerKubernetesResource(resource, version, 'Service');
  return resource;
}
/** Create a selector-based NetworkPolicy with bounded port forms. */
export function createNetworkPolicy<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'NetworkPolicy', V>,
): KubeNetworkPolicy {
  validateKubernetesAuthor(version, 'NetworkPolicy', props);
  const { spec, ...rest } = structuredClone(props);
  const { ingress, egress, ...fields } = spec;
  const resource = new KubeNetworkPolicy(scope, id, {
    ...rest,
    spec: {
      ...fields,
      ...(ingress === undefined
        ? {}
        : {
            ingress: ingress.map(({ ports, ...rule }) => ({
              ...rule,
              ...(ports === undefined ? {} : { ports: ports.map(networkPort) }),
            })),
          }),
      ...(egress === undefined
        ? {}
        : {
            egress: egress.map(({ ports, ...rule }) => ({
              ...rule,
              ...(ports === undefined ? {} : { ports: ports.map(networkPort) }),
            })),
          }),
    },
  });
  registerKubernetesResource(resource, version, 'NetworkPolicy');
  return resource;
}
/** Create an autoscaling/v2 Deployment HPA with resource utilization targets. */
export function createHorizontalPodAutoscaler<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'HorizontalPodAutoscaler', V>,
): KubeHorizontalPodAutoscalerV2 {
  validateKubernetesAuthor(version, 'HorizontalPodAutoscaler', props);
  const resource = new KubeHorizontalPodAutoscalerV2(scope, id, structuredClone(props));
  registerKubernetesResource(resource, version, 'HorizontalPodAutoscaler');
  return resource;
}
/** Create a validating admission policy; CEL compilation is performed by Kubernetes. */
export function createValidatingAdmissionPolicy<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'ValidatingAdmissionPolicy', V>,
): KubeValidatingAdmissionPolicy {
  validateKubernetesAuthor(version, 'ValidatingAdmissionPolicy', props);
  const resource = new KubeValidatingAdmissionPolicy(scope, id, structuredClone(props));
  registerKubernetesResource(resource, version, 'ValidatingAdmissionPolicy');
  return resource;
}
/** Create a validating admission policy binding with explicit actions. */
export function createValidatingAdmissionPolicyBinding<V extends KubernetesVersion>(
  version: V,
  scope: Construct,
  id: string,
  props: Props<'ValidatingAdmissionPolicyBinding', V>,
): KubeValidatingAdmissionPolicyBinding {
  validateKubernetesAuthor(version, 'ValidatingAdmissionPolicyBinding', props);
  const resource = new KubeValidatingAdmissionPolicyBinding(scope, id, structuredClone(props));
  registerKubernetesResource(resource, version, 'ValidatingAdmissionPolicyBinding');
  return resource;
}

import { App, Chart } from 'cdk8s';
import {
  createPod,
  createDeployment,
  createJob,
  createService,
  createNetworkPolicy,
  createHorizontalPodAutoscaler,
  createValidatingAdmissionPolicy,
  createValidatingAdmissionPolicyBinding,
  type KubernetesVersion,
  type KubernetesResourceProps,
} from 'timonel';

export const workloadKinds = [
  'Pod',
  'Deployment',
  'Job',
  'Service',
  'NetworkPolicy',
  'HorizontalPodAutoscaler',
  'ValidatingAdmissionPolicy',
  'ValidatingAdmissionPolicyBinding',
] as const;

/** Shared typed fixture, with a namespace-scoped admission rule and no external image pull. */
export function schemaWorkloads(version: KubernetesVersion, namespace: string, image: string) {
  const chart = new Chart(new App(), 'workload-schema');
  const metadata = (name: string) => ({ name, namespace });
  const labels = { app: 'schema-workload' };
  const container: KubernetesResourceProps<KubernetesVersion, 'Pod'>['spec']['containers'][number] =
    {
      name: 'main',
      image,
      imagePullPolicy: 'Never',
      command: ['sh', '-c', 'sleep 3600'],
      ports: [{ name: 'http', containerPort: 8080, protocol: 'TCP' }],
      resources: {
        requests: { cpu: '10m', memory: '8Mi' },
        limits: { cpu: '100m', memory: '32Mi' },
      },
      env: [{ name: 'FIXTURE_MODE', value: 'test' }],
    };
  const pod = createPod(version, chart, 'pod', {
    metadata: metadata('schema-pod'),
    spec: { containers: [container], restartPolicy: 'Always', automountServiceAccountToken: false },
  });
  const deployment = createDeployment(version, chart, 'deployment', {
    metadata: metadata('schema-deployment'),
    spec: {
      replicas: 1,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          containers: [container],
          automountServiceAccountToken: false,
          restartPolicy: 'Always',
        },
      },
    },
  });
  const job = createJob(version, chart, 'job', {
    metadata: metadata('schema-job'),
    spec: {
      backoffLimit: 0,
      completions: 1,
      parallelism: 1,
      template: {
        spec: {
          restartPolicy: 'Never',
          automountServiceAccountToken: false,
          containers: [{ ...container, command: ['sh', '-c', 'printf WORKLOAD_SCHEMA_JOB_OK'] }],
        },
      },
    },
  });
  const service = createService(version, chart, 'service', {
    metadata: metadata('schema-service'),
    spec: {
      type: 'ClusterIP',
      selector: labels,
      ports: [
        { name: 'http', port: 80, targetPort: 'http', protocol: 'TCP' },
        { name: 'numeric', port: 81, targetPort: 8080, protocol: 'TCP' },
      ],
    },
  });
  const network = createNetworkPolicy(version, chart, 'network', {
    metadata: metadata('schema-network'),
    spec: {
      podSelector: { matchLabels: labels },
      policyTypes: ['Ingress', 'Egress'],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: labels } }],
          ports: [
            { port: 'http', protocol: 'TCP' },
            { port: 8080, endPort: 8081, protocol: 'TCP' },
          ],
        },
      ],
      egress: [{}],
    },
  });
  const hpa = createHorizontalPodAutoscaler(version, chart, 'hpa', {
    metadata: metadata('schema-hpa'),
    spec: {
      minReplicas: 1,
      maxReplicas: 2,
      scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'schema-deployment' },
      metrics: [
        {
          type: 'Resource',
          resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 80 } },
        },
      ],
    },
  });
  const policy = createValidatingAdmissionPolicy(version, chart, 'policy', {
    metadata: { name: 'schema-policy' },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': namespace } },
        resourceRules: [
          {
            apiGroups: [''],
            apiVersions: ['v1'],
            operations: ['CREATE', 'UPDATE'],
            resources: ['configmaps'],
            scope: 'Namespaced',
          },
        ],
        matchPolicy: 'Exact',
      },
      validations: [
        {
          expression: "object.metadata.name != 'schema-blocked'",
          message: 'TIMONEL_SCHEMA_POLICY_DENIED',
          reason: 'Forbidden',
        },
      ],
    },
  });
  const binding = createValidatingAdmissionPolicyBinding(version, chart, 'policy-binding', {
    metadata: { name: 'schema-policy-binding' },
    spec: { policyName: 'schema-policy', validationActions: ['Deny'] },
  });
  return { chart, pod, deployment, job, service, network, hpa, policy, binding };
}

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
} from 'timonel';
import { schemaWorkloads } from '../fixtures/native/schema-workloads.ts';
const versions = [
  '1.34.0',
  '1.35.0',
  '1.36.0',
  '1.37.0',
] as const satisfies readonly KubernetesVersion[];
for (const v of versions) schemaWorkloads(v, 'fixture', 'busybox:test');
const chart = new Chart(new App(), 'negative');
const metadata = { name: 'fixture' };
const c = { name: 'main', image: 'busybox:test' };
const v = '1.37.0';
createPod(v, chart, 'pod', {
  metadata,
  spec: {
    containers: [
      {
        ...c,
        resources: {
          requests: {
            // @ts-expect-error Quantities in this profile use strings.
            cpu: 1,
          },
        },
      },
    ],
  },
});
createDeployment(v, chart, 'deployment', {
  metadata,
  // @ts-expect-error A typed selector is mandatory.
  spec: { template: { metadata: { labels: { app: 'a' } }, spec: { containers: [c] } } },
});
createJob(v, chart, 'job', {
  metadata,
  spec: {
    template: {
      // @ts-expect-error Job requires an explicit Never or OnFailure restart policy.
      spec: { containers: [c] },
    },
  },
});
createService(v, chart, 'service', {
  metadata,
  spec: {
    selector: { app: 'a' },
    ports: [
      {
        port: 80,
        // @ts-expect-error Target port is an integer or string, not a boolean.
        targetPort: true,
      },
    ],
  },
});
createNetworkPolicy(v, chart, 'network', {
  metadata,
  spec: {
    podSelector: {},
    policyTypes: [
      // @ts-expect-error Only Ingress and Egress are admitted.
      'Other',
    ],
  },
});
createHorizontalPodAutoscaler(v, chart, 'hpa', {
  metadata,
  spec: {
    minReplicas: 1,
    maxReplicas: 2,
    scaleTargetRef: {
      apiVersion: 'apps/v1',
      // @ts-expect-error This profile selects Deployment or StatefulSet targets.
      kind: 'DaemonSet',
      name: 'fixture',
    },
    metrics: [],
  },
});
createValidatingAdmissionPolicy(v, chart, 'policy', {
  metadata,
  spec: {
    failurePolicy: 'Fail',
    matchConstraints: { resourceRules: [] },
    validations: [
      {
        // @ts-expect-error CEL is a string; raw objects are not supported.
        expression: true,
      },
    ],
  },
});
createValidatingAdmissionPolicyBinding(v, chart, 'binding', {
  metadata: {
    name: 'fixture',
    // @ts-expect-error Admission policy bindings are cluster-scoped.
    namespace: 'fixture',
  },
  spec: { policyName: 'fixture', validationActions: ['Deny'] },
});

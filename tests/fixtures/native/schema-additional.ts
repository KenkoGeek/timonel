import { App, Chart } from 'cdk8s';
import {
  createStatefulSet,
  createDaemonSet,
  createCronJob,
  createIngress,
  createPersistentVolumeClaim,
  createPodDisruptionBudget,
  createHorizontalPodAutoscaler,
  createValidatingAdmissionPolicy,
  type KubernetesVersion,
} from 'timonel';

export const additionalKinds = [
  'StatefulSet',
  'DaemonSet',
  'CronJob',
  'Ingress',
  'PersistentVolumeClaim',
  'PodDisruptionBudget',
] as const;

/** Restricted controller and storage profiles, with explicit boundary values. */
export function additionalSchemaFixture(
  version: KubernetesVersion,
  runtime?: { namespace: string; image: string },
) {
  const chart = new Chart(new App(), 'additional');
  const metadata = (name: string) => ({ name, namespace: runtime?.namespace ?? 'fixture' });
  const labels = { app: 'fixture' };
  const container = {
    name: 'main',
    image: runtime?.image ?? 'busybox:test',
    imagePullPolicy: 'Never' as const,
    command: ['sh', '-c', 'sleep 3600'],
    resources: { requests: { cpu: '10m', memory: '8Mi' } },
  };
  const template = { metadata: { labels }, spec: { containers: [container] } };
  const stateful = createStatefulSet(version, chart, 'stateful', {
    metadata: metadata('stateful'),
    spec: {
      serviceName: 'headless',
      selector: { matchLabels: labels },
      template,
      replicas: runtime ? 1 : 0,
      podManagementPolicy: 'Parallel',
    },
  });
  const daemon = createDaemonSet(version, chart, 'daemon', {
    metadata: metadata('daemon'),
    spec: {
      selector: { matchLabels: { app: 'daemon' } },
      template: { ...template, metadata: { labels: { app: 'daemon' } } },
      minReadySeconds: 0,
    },
  });
  const cron = createCronJob(version, chart, 'cron', {
    metadata: metadata('cron'),
    spec: {
      schedule: '*/15 0-23 1,15 * 1-5',
      timeZone: 'Etc/UTC',
      startingDeadlineSeconds: 2147483648,
      concurrencyPolicy: 'Forbid',
      suspend: true,
      // Keep the derived Job available for runtime log assertions.
      successfulJobsHistoryLimit: runtime ? 1 : 0,
      jobTemplate: {
        spec: {
          backoffLimit: 0,
          template: {
            spec: {
              containers: [{ ...container, command: ['sh', '-c', 'printf CRON_OK'] }],
              restartPolicy: 'Never',
            },
          },
        },
      },
    },
  });
  const ingress = createIngress(version, chart, 'ingress', {
    metadata: metadata('ingress'),
    spec: {
      ingressClassName: 'fixture',
      defaultBackend: { service: { name: 'headless', port: { number: 80 } } },
      rules: [
        {
          host: '*.example.test',
          http: {
            paths: [
              {
                path: '/api',
                pathType: 'Prefix',
                backend: { service: { name: 'headless', port: { name: 'http' } } },
              },
            ],
          },
        },
      ],
      tls: [{ hosts: ['*.example.test'], secretName: 'fixture-tls' }],
    },
  });
  const pvc = createPersistentVolumeClaim(version, chart, 'pvc', {
    metadata: metadata('pvc'),
    spec: {
      accessModes: ['ReadWriteOnce'],
      resources: { requests: { storage: '1Gi' }, limits: { storage: '2Gi' } },
      storageClassName: '',
      volumeMode: 'Filesystem',
    },
  });
  const pdb = createPodDisruptionBudget(version, chart, 'pdb', {
    metadata: metadata('pdb'),
    spec: {
      selector: { matchLabels: labels },
      maxUnavailable: '25%',
      unhealthyPodEvictionPolicy: 'AlwaysAllow',
    },
  });
  const hpa = createHorizontalPodAutoscaler(version, chart, 'hpa', {
    metadata: metadata('hpa'),
    spec: {
      minReplicas: 1,
      maxReplicas: 3,
      scaleTargetRef: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'stateful' },
      metrics: [
        {
          type: 'Resource',
          resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 80 } },
        },
      ],
      behavior: {
        scaleUp: {
          selectPolicy: 'Max',
          stabilizationWindowSeconds: 0,
          policies: [{ type: 'Pods', value: 1, periodSeconds: 15 }],
        },
        scaleDown: { selectPolicy: 'Disabled' },
      },
    },
  });
  const policy = createValidatingAdmissionPolicy(version, chart, 'policy', {
    metadata: { name: 'additional-policy' },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: {
        namespaceSelector: {
          matchLabels: { 'kubernetes.io/metadata.name': runtime?.namespace ?? 'fixture' },
        },
        resourceRules: [
          {
            apiGroups: [''],
            apiVersions: ['v1'],
            operations: ['CREATE'],
            resources: ['configmaps'],
            scope: 'Namespaced',
          },
        ],
      },
      matchConditions: [
        { name: 'selected', expression: "object.metadata.name.startsWith('fixture')" },
      ],
      variables: [{ name: 'allowed', expression: "object.metadata.name != 'fixture-blocked'" }],
      validations: [{ expression: 'variables.allowed', message: 'ADDITIONAL_DENIED' }],
      auditAnnotations: [
        { key: 'decision', valueExpression: "variables.allowed ? 'allowed' : 'denied'" },
      ],
    },
  });
  return { chart, stateful, daemon, cron, ingress, pvc, pdb, hpa, policy };
}

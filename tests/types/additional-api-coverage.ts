import { App, Chart } from 'cdk8s';
import {
  createStatefulSet,
  createDaemonSet,
  createCronJob,
  createIngress,
  createPersistentVolumeClaim,
  createPodDisruptionBudget,
} from 'timonel';
import { additionalSchemaFixture } from '../fixtures/native/schema-additional.ts';
for (const v of ['1.34.0', '1.35.0', '1.36.0', '1.37.0'] as const) additionalSchemaFixture(v);
const v = '1.37.0';
const chart = new Chart(new App(), 'negative');
const metadata = { name: 'fixture' };
const labels = { app: 'fixture' };
const c = { name: 'main', image: 'busybox:test' };
const template = { metadata: { labels }, spec: { containers: [c] } };
createStatefulSet(v, chart, 'stateful', {
  metadata,
  // @ts-expect-error serviceName is required.
  spec: { selector: { matchLabels: labels }, template },
});
createDaemonSet(v, chart, 'daemon', {
  metadata,
  // @ts-expect-error selector is required.
  spec: { template },
});
createCronJob(v, chart, 'cron', {
  metadata,
  spec: {
    schedule: '* * * * *',
    jobTemplate: {
      spec: {
        template: {
          // @ts-expect-error CronJob requires explicit job restart policy.
          spec: { containers: [c] },
        },
      },
    },
  },
});
createIngress(v, chart, 'ingress', {
  metadata,
  spec: {
    rules: [
      {
        http: {
          paths: [
            {
              path: '/',
              // @ts-expect-error Unsupported path type.
              pathType: 'Other',
              backend: { service: { name: 'fixture', port: { number: 80 } } },
            },
          ],
        },
      },
    ],
  },
});
createPersistentVolumeClaim(v, chart, 'pvc', {
  metadata,
  spec: {
    accessModes: ['ReadWriteOnce'],
    resources: {
      requests: {
        // @ts-expect-error Quantity strings only.
        storage: 1,
      },
    },
  },
});
createPodDisruptionBudget(v, chart, 'pdb', {
  metadata,
  spec: {
    selector: { matchLabels: labels },
    // @ts-expect-error Availability bound is integer or percentage, not boolean.
    maxUnavailable: true,
  },
});

import assert from 'node:assert/strict';
import test from 'node:test';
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
  kubernetesSchemaEvidence,
  kubernetesApiAvailable,
  compileCdk8sChart,
  TimonelError,
} from 'timonel';
import { additionalSchemaFixture, additionalKinds } from '../fixtures/native/schema-additional.ts';
const versions = ['1.34.0', '1.35.0', '1.36.0', '1.37.0'] as const;

test('24 additional profiles and expanded HPA/admission preserve exact synthesized fields', async () => {
  for (const version of versions) {
    const { chart, stateful, daemon, cron, ingress, pvc, pdb, hpa, policy } =
      additionalSchemaFixture(version);
    assert.equal(stateful.toJson().spec.serviceName, 'headless');
    assert.equal(stateful.toJson().spec.replicas, 0);
    assert.equal(daemon.toJson().spec.template.spec.containers[0].resources.requests.cpu, '10m');
    assert.equal(cron.toJson().spec.startingDeadlineSeconds, 2147483648);
    assert.equal(cron.toJson().spec.jobTemplate.spec.template.spec.restartPolicy, 'Never');
    assert.equal(cron.toJson().spec.successfulJobsHistoryLimit, 0);
    assert.equal(ingress.toJson().spec.defaultBackend.service.port.number, 80);
    assert.equal(ingress.toJson().spec.rules[0].http.paths[0].backend.service.port.name, 'http');
    assert.equal(pvc.toJson().spec.resources.requests.storage, '1Gi');
    assert.equal(pvc.toJson().spec.storageClassName, '');
    assert.equal(pdb.toJson().spec.maxUnavailable, '25%');
    assert.equal(hpa.toJson().spec.scaleTargetRef.kind, 'StatefulSet');
    assert.equal(hpa.toJson().spec.behavior.scaleUp.policies[0].periodSeconds, 15);
    assert.equal(policy.toJson().spec.variables[0].name, 'allowed');
    assert.equal(policy.toJson().spec.auditAnnotations[0].key, 'decision');
    for (const kind of additionalKinds) {
      const evidence = kubernetesSchemaEvidence(version, kind);
      assert.equal(evidence.kind, kind);
      assert.equal(evidence.scope, 'Namespaced');
      assert.ok(kubernetesApiAvailable(version, evidence.apiVersion, kind));
    }
    assert.deepEqual(await compileCdk8sChart(chart), await compileCdk8sChart(chart));
  }
});

test('additional profiles reject invalid ranges, selectors, storage and policy before construction', () => {
  const metadata = { name: 'fixture' };
  const labels = { app: 'fixture' };
  const c = { name: 'main', image: 'busybox:test' };
  const template = { metadata: { labels }, spec: { containers: [c] } };
  const workload = { selector: { matchLabels: labels }, template };
  const jobTemplate = { spec: { template: { spec: { containers: [c], restartPolicy: 'Never' } } } };
  const cron = { jobTemplate, schedule: '*/15 * * * *' };
  const backend = { service: { name: 'fixture', port: { number: 80 } } };
  const pvc = { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } };
  const hpa = {
    minReplicas: 1,
    maxReplicas: 2,
    scaleTargetRef: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'fixture' },
    metrics: [
      {
        type: 'Resource',
        resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 80 } },
      },
    ],
  };
  const policy = {
    failurePolicy: 'Fail',
    matchConstraints: {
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
    validations: [{ expression: 'true' }],
  };
  const cases = [
    [createCronJob, { metadata: { name: 'a'.repeat(53) }, spec: cron }],
    [
      createPersistentVolumeClaim,
      {
        metadata,
        spec: { ...pvc, resources: { requests: { storage: '2Gi' }, limits: { storage: '1Gi' } } },
      },
    ],
    [
      createPersistentVolumeClaim,
      { metadata, spec: { ...pvc, selector: { matchLabels: { 'invalid key': 'value' } } } },
    ],
    [
      createPodDisruptionBudget,
      {
        metadata,
        spec: { selector: { matchLabels: { 'invalid key': 'value' } }, minAvailable: 1 },
      },
    ],

    [createStatefulSet, { metadata, spec: { ...workload, serviceName: '' } }],
    [createStatefulSet, { metadata, spec: { ...workload, serviceName: 'fixture', replicas: -1 } }],
    [
      createDaemonSet,
      { metadata, spec: { ...workload, selector: { matchLabels: { app: 'other' } } } },
    ],
    [createCronJob, { metadata, spec: { ...cron, schedule: '60 * * * *' } }],
    [createCronJob, { metadata, spec: { ...cron, schedule: '*/0 * * * *' } }],
    [createCronJob, { metadata, spec: { ...cron, schedule: '10-1 * * * *' } }],
    [createCronJob, { metadata, spec: { ...cron, schedule: '* * 0 * *' } }],
    [createCronJob, { metadata, spec: { ...cron, schedule: '* * * 13 *' } }],
    [createCronJob, { metadata, spec: { ...cron, schedule: '* * * * 7' } }],
    [createCronJob, { metadata, spec: { ...cron, timeZone: 'Invalid/Zone' } }],
    [createCronJob, { metadata, spec: { ...cron, startingDeadlineSeconds: 9007199254740992 } }],
    [createIngress, { metadata, spec: {} }],
    [
      createIngress,
      {
        metadata,
        spec: {
          defaultBackend: { service: { name: 'fixture', port: { name: 'http', number: 80 } } },
        },
      },
    ],
    [
      createIngress,
      {
        metadata,
        spec: {
          rules: [
            { host: '127.0.0.1', http: { paths: [{ path: '/', pathType: 'Prefix', backend }] } },
          ],
        },
      },
    ],
    [
      createIngress,
      {
        metadata,
        spec: { rules: [{ http: { paths: [{ path: '/../x', pathType: 'Prefix', backend }] } }] },
      },
    ],
    [
      createPersistentVolumeClaim,
      { metadata, spec: { ...pvc, accessModes: ['ReadWriteOnce', 'ReadWriteOncePod'] } },
    ],
    [
      createPersistentVolumeClaim,
      { metadata, spec: { ...pvc, resources: { requests: { storage: '0Gi' } } } },
    ],
    [
      createPersistentVolumeClaim,
      { metadata, spec: { ...pvc, resources: { requests: { storage: '9Ei' } } } },
    ],
    [
      createPersistentVolumeClaim,
      { metadata, spec: { ...pvc, resources: { requests: { memory: '1Gi' } } } },
    ],
    [
      createPodDisruptionBudget,
      { metadata, spec: { selector: { matchLabels: labels }, maxUnavailable: '101%' } },
    ],
    [
      createPodDisruptionBudget,
      { metadata, spec: { selector: { matchLabels: labels }, minAvailable: 1, maxUnavailable: 1 } },
    ],
    [createPodDisruptionBudget, { metadata, spec: { selector: {}, minAvailable: 1 } }],
    [
      createHorizontalPodAutoscaler,
      { metadata, spec: { ...hpa, behavior: { scaleUp: { stabilizationWindowSeconds: 3601 } } } },
    ],
    [
      createHorizontalPodAutoscaler,
      {
        metadata,
        spec: {
          ...hpa,
          behavior: { scaleUp: { policies: [{ type: 'Pods', periodSeconds: 1801, value: 1 }] } },
        },
      },
    ],
    [
      createValidatingAdmissionPolicy,
      {
        metadata,
        spec: {
          ...policy,
          variables: [
            { name: 'duplicate', expression: 'true' },
            { name: 'duplicate', expression: 'true' },
          ],
        },
      },
    ],
    [
      createValidatingAdmissionPolicy,
      { metadata, spec: { ...policy, matchConditions: [{ name: 'condition', expression: '' }] } },
    ],
  ] as const;
  for (const version of versions) {
    const chart = new Chart(new App(), 'negative');
    for (const [factory, props] of cases)
      assert.throws(
        () => Reflect.apply(factory, undefined, [version, chart, 'invalid', props]),
        TimonelError,
      );
    assert.equal(chart.node.children.length, 0);
  }
});

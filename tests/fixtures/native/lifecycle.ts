import { App, Chart } from 'cdk8s';
import { KubeConfigMap, KubeJob, KubePod } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Component,
  StaticCrd,
  registerHook,
  registerHelmTest,
  conditionResource,
  valuesRef,
  type StaticCrdOptions,
} from 'timonel';

/** Independent, restricted structural schema; the description remains static data. */
export const crdOptions = {
  group: 'fixtures.timonel.example',
  names: { plural: 'voyages', singular: 'voyage', kind: 'Voyage' },
  scope: 'Namespaced',
  versions: [
    {
      name: 'v1',
      served: true,
      storage: true,
      status: true,
      schema: {
        type: 'object',
        properties: {
          spec: {
            type: 'object',
            required: ['replicas'],
            properties: {
              replicas: { type: 'integer', minimum: 0, maximum: 5 },
              message: {
                type: 'string',
                description: '{{ fail "static CRD text" }}',
                maxLength: 64,
              },
              routes: { type: 'array', items: { type: 'string' }, maxItems: 5 },
            },
          },
          status: { type: 'object', properties: { ready: { type: 'boolean' } } },
        },
        required: ['spec'],
      },
    },
    {
      name: 'v1beta1',
      served: true,
      storage: false,
      schema: {
        type: 'object',
        properties: {
          spec: { type: 'object', properties: { replicas: { type: 'integer', minimum: 0 } } },
        },
      },
    },
  ],
} as const satisfies StaticCrdOptions;

export function lifecycleFixture(runtime?: { readonly image: string }) {
  const image = runtime?.image ?? 'busybox:1.37';
  const pull = runtime === undefined ? {} : { imagePullPolicy: 'Never' };
  const app = new App();
  const resources = new Chart(app, 'lifecycle');
  const ordinary = new KubeConfigMap(resources, 'ordinary', {
    metadata: { name: 'ordinary' },
    data: { mode: 'normal' },
  });
  const job = (name: string) =>
    new KubeJob(resources, name, {
      metadata: { name, annotations: { 'fixture.example/purpose': 'lifecycle' } },
      spec: {
        backoffLimit: 0,
        template: {
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            containers: [
              { name: 'check', image, ...pull, command: ['sh', '-c', 'printf fixture'] },
            ],
          },
        },
      },
    });
  const before = job('before');
  registerHook(before, {
    events: ['pre-rollback', 'pre-delete', 'pre-upgrade', 'pre-install'],
    weight: -20,
    deletePolicies: ['hook-failed', 'before-hook-creation'],
    outputLogPolicies: ['hook-failed'],
  });
  const after = job('after');
  registerHook(after, {
    events: ['post-rollback', 'post-delete', 'post-upgrade', 'post-install'],
    weight: 20,
    deletePolicies: ['hook-succeeded'],
    outputLogPolicies: ['hook-succeeded', 'hook-failed'],
  });
  const testJob = job('helm-test-job');
  registerHelmTest(testJob, {
    weight: 5,
    deletePolicies: ['before-hook-creation', 'hook-succeeded'],
  });
  const testPod = new KubePod(resources, 'helm-test-pod', {
    metadata: { name: 'helm-test-pod' },
    spec: {
      restartPolicy: 'Never',
      automountServiceAccountToken: false,
      containers: [{ name: 'check', image, ...pull, command: ['true'] }],
    },
  });
  registerHelmTest(testPod);
  conditionResource(testPod, valuesRef<{ includePod: boolean }>().field('includePod'));
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'definitions', version: '1.0.0' },
    packaging: { crds: [new StaticCrd(crdOptions)] },
  });
  const definition = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    values: { includePod: true },
    dependencies: [{ chart: child }],
  });
  return {
    definition,
    component: new Component({ id: 'lifecycle', chart: definition, resources }),
    resources,
    ordinary,
    before,
    after,
    testJob,
    testPod,
  };
}

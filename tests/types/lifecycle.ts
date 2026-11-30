import { App, Chart } from 'cdk8s';
import { KubeConfigMap, KubeJob } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  StaticCrd,
  registerHook,
  registerHelmTest,
  type StaticCrdSchema,
  type ChartPackagingOptions,
} from 'timonel';
const chart = new Chart(new App(), 'fixture');
const job = new KubeJob(chart, 'job');
const config = new KubeConfigMap(chart, 'config');
registerHook(job, {
  events: ['pre-install', 'pre-upgrade'],
  weight: -10,
  outputLogPolicies: ['hook-failed'],
});
registerHelmTest(job, { deletePolicies: ['before-hook-creation', 'hook-succeeded'] });
// @ts-expect-error Unknown Helm event.
registerHook(job, { events: ['crd-install'] });
// @ts-expect-error Nonempty event set.
registerHook(job, { events: [] });
// @ts-expect-error Unknown deletion policy.
registerHook(job, { events: ['test'], deletePolicies: ['never'] });
// @ts-expect-error Test events are fixed, not caller-defined.
registerHelmTest(job, { events: ['post-install'] });
// Generated cdk8s classes are structurally equivalent; runtime GVK checks reject this.
registerHelmTest(config);
const schema: StaticCrdSchema = {
  type: 'object',
  properties: {
    spec: { type: 'object', properties: { replicas: { type: 'integer', minimum: 0 } } },
  },
};
const valid = new StaticCrd({
  group: 'fixture.example',
  names: { kind: 'Widget', plural: 'widgets', singular: 'widget' },
  scope: 'Namespaced',
  versions: [{ name: 'v1', served: true, storage: true, schema }],
});
const packaging: ChartPackagingOptions = { crds: [valid] };
// @ts-expect-error Arbitrary YAML/JSON content is not a CRD declaration.
const raw: ChartPackagingOptions = { crds: [{ name: 'widgets.fixture.example', content: 'raw' }] };
// @ts-expect-error Raw reference is not a supported structural schema.
const reference: StaticCrdSchema = { type: 'string', $ref: 'https://example.invalid' };
// @ts-expect-error Arrays require an explicitly typed item schema.
const array: StaticCrdSchema = { type: 'array' };
void [packaging, raw, reference, array];

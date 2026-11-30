import { App, Chart } from 'cdk8s';
import {
  createWorkload,
  createWorkloadService,
  KubeConfigMap,
  KubeServiceAccount,
} from '../../../dist/integrations/cdk8s/compat/index.js';
import { Construct } from 'constructs';

/** Real existing app with multiple independent charts and typed resources. */
export function cdk8sFixture() {
  const app = new App();
  const group = new Construct(app, 'fleet');
  const chart = new Chart(group, 'application', {
    namespace: 'fixture',
    labels: { 'app.kubernetes.io/part-of': 'fleet' },
  });
  const workload = new Construct(chart, 'workload');
  const selector = { 'app.kubernetes.io/name': 'fleet-worker' };
  const deployment = createWorkload(workload, 'worker', {
    metadata: { name: 'fleet-worker' },
    replicas: 2,
    selector,
    containers: [{ name: 'worker', image: 'nginx:1.28', ports: [{ containerPort: 80 }] }],
  });
  const service = createWorkloadService(workload, 'service', {
    metadata: { name: 'fleet-worker' },
    selector,
    ports: [{ port: 80 }],
  });
  const config = new KubeConfigMap(chart, 'configuration', {
    metadata: { name: 'fleet-config' },
    data: {
      yes: 'yes',
      zero: '001',
      multiline: 'first\nsecond\n',
      template: '{{ fail "data only" }}',
      'odd.key': 'a"\\b😀',
    },
  });
  const account = new KubeServiceAccount(chart, 'account', {
    metadata: { name: 'fleet-account' },
    automountServiceAccountToken: false,
  });
  deployment.node.addDependency(config, account);
  const sibling = new Chart(group, 'sibling');
  new KubeConfigMap(sibling, 'excluded', { data: { owner: 'sibling' } });
  const nested = new Chart(chart, 'nested');
  new KubeConfigMap(nested, 'excluded', { data: { owner: 'nested' } });
  return { app, group, chart, workload, deployment, service, config, account, sibling, nested };
}

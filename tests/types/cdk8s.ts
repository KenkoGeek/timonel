import { App, Chart } from 'cdk8s';
import {
  createWorkload,
  createWorkloadService,
  KubeConfigMap,
  KubeServiceAccount,
} from '../../dist/integrations/cdk8s/compat/index.js';
import { Construct } from 'constructs';
import { compileCdk8sChart, type NativeChartFile } from 'timonel';

const app = new App();
const group = new Construct(app, 'group');
const chart = new Chart(group, 'chart');
const selector = { app: 'worker' };
const containers = [{ name: 'worker', image: 'nginx:1.28', ports: [{ containerPort: 80 }] }];
const deployment = createWorkload(chart, 'worker', { replicas: 2, selector, containers });
createWorkloadService(chart, 'service', { selector, ports: [{ port: 80 }] });
const config = new KubeConfigMap(chart, 'config', { data: { enabled: 'false' } });
deployment.node.addDependency(config);
new KubeServiceAccount(chart, 'account', { automountServiceAccountToken: false });
const files: Promise<readonly NativeChartFile[]> = compileCdk8sChart(chart);
void files;

// @ts-expect-error A construct group is not a cdk8s chart.
compileCdk8sChart(group);
// @ts-expect-error Raw manifests are not input to this adapter.
compileCdk8sChart([{ apiVersion: 'v1', kind: 'ConfigMap' }]);
// @ts-expect-error The typed bridge rejects invalid replica types.
createWorkload(chart, 'invalid', { replicas: '2', selector, containers });
// @ts-expect-error Typed Kubernetes fields remain checked.
new KubeServiceAccount(chart, 'invalid-account', { automountServiceAccountToken: 'false' });
// @ts-expect-error ConfigMap data must be strings.
new KubeConfigMap(chart, 'invalid-config', { data: { enabled: false } });

createWorkload(chart, 'invalid-port', {
  selector,
  // @ts-expect-error Container ports remain typed.
  containers: [{ name: 'worker', ports: [{ containerPort: '80' }] }],
});
// @ts-expect-error Services require an explicit selector.
createWorkloadService(chart, 'missing-selector', { ports: [{ port: 80 }] });

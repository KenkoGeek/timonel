import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { Voyage, Component, ChartDefinition } from 'timonel';

const app = new App();
const scope = new Construct(app, 'group');
const resources = new Chart(scope, 'worker');
const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
const voyage = new Voyage('fleet');
const worker: Component = voyage.add(new Component({ id: 'worker', chart, resources }));
const existing: Chart | undefined = worker.resources;
void existing;
const snapshot: readonly Component[] = voyage.components;
void snapshot;

// @ts-expect-error No raw chart manifests.
new Component({ id: 'raw', chart: 'apiVersion: v1' });
// @ts-expect-error A construct group is not a resource chart.
new Component({ id: 'group', chart, resources: scope });
new Component({
  id: 'fake',
  // @ts-expect-error Native chart definitions are branded.
  chart: { kind: 'application', metadata: { name: 'fake', version: '1.0.0' } },
});
// @ts-expect-error Only actual Component instances may be added.
voyage.add({ id: 'fake', chart, resources });
// @ts-expect-error Identity is immutable.
worker.id = 'changed';
// @ts-expect-error Component snapshots cannot be mutated.
voyage.components.push(worker);

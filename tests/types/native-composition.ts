import { App, Chart } from 'cdk8s';
import {
  CapabilityProfile,
  ChartDefinition,
  Component,
  compile,
  compileChartFiles,
  buildArtifact,
  type RigDefinition,
} from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'example', version: '1.0.0' },
});
const resources = new Chart(new App(), 'resources');
const components = [new Component({ id: 'example', chart, resources })];
const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
const entry: RigDefinition = { chart, capabilities, components };
void compile(chart, { capabilities, components });
void compileChartFiles(chart, undefined, components);
void buildArtifact(chart, { capabilities, components });
void entry;
void compile(chart, {
  capabilities,
  // @ts-expect-error Raw resources cannot be associated with a chart.
  components: [{ id: 'example', chart, resources: [{ kind: 'ConfigMap' }] }],
});
// @ts-expect-error A template emitter is not a component association.
void compileChartFiles(chart, undefined, () => [{ path: 'templates/raw.yaml', content: 'raw' }]);

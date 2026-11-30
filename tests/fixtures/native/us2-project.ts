import {
  ChartDefinition,
  Component,
  CapabilityProfile,
  bindConfigMapData,
  valuesRef,
  importChart,
  defineCustomResource,
  type RigDefinition,
  type ContentDigest,
} from 'timonel';
import { KubeSecret } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { cdk8sFixture } from './cdk8s-chart.ts';
import { Widget, widgetOptions } from './custom-widget.ts';

/** Build a new caller-owned native tree for each independent compiler process. */
export async function certificationProject(
  cacheRoot: string,
  lockDigest?: ContentDigest,
  policyViolation = false,
): Promise<RigDefinition> {
  const fixture = cdk8sFixture();
  bindConfigMapData(fixture.config, 'multiline', valuesRef<{ message: string }>().field('message'));
  defineCustomResource(Widget, widgetOptions)(fixture.chart, 'certification-widget', {
    replicas: 0,
    message: 'literal {{ fail "not a template" }}',
  });
  if (policyViolation)
    new KubeSecret(fixture.chart, 'policy-probe', {
      metadata: { name: 'synthetic-secret-name' },
      stringData: { probe: 'synthetic-secret-value' },
    });
  const imported =
    lockDigest === undefined
      ? undefined
      : await importChart({ kind: 'cached', lockDigest }, { cacheRoot });
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'child', version: '1.0.0' },
    dependencies: imported === undefined ? [] : [{ chart: imported, alias: 'primary' }],
    values: imported === undefined ? {} : { primary: { count: 2 } },
  });
  const chart = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: child }],
    values: { message: 'default' },
  });
  return {
    chart,
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    components: [
      new Component({ id: 'fleet', chart, resources: fixture.chart }),
      new Component({ id: 'child', chart: child, resources: fixture.nested }),
    ],
  };
}

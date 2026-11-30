import { ApiObject, App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { Widget, widgetOptions } from '../fixtures/native/custom-widget.ts';
import {
  bindConfigMapData,
  defineCustomResource,
  ChartDefinition,
  Component,
  Expression,
  Template,
  TemplateHelper,
  compileCdk8sChart,
  compileChartFiles,
  literal,
  serializeTemplates,
  valuesRef,
} from 'timonel';
const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'audit', version: '1.0.0' },
});
const values = valuesRef<{ enabled: boolean }>();
void serializeTemplates([
  Template.when(values.field('enabled'), [Template.emit(literal('{{ lookup }}'))]),
]);
// @ts-expect-error Raw template source is not a fragment.
serializeTemplates(['{{ lookup }}']);
// @ts-expect-error Raw source is not an expression.
Template.emit('{{ lookup }}');
// @ts-expect-error Raw helper body is not a structured fragment.
new TemplateHelper<string>('audit.raw', () => ['{{ lookup }}']);
// @ts-expect-error Raw manifests are not cdk8s charts.
compileCdk8sChart([{ kind: 'ConfigMap' }]);
// @ts-expect-error Raw resources are not component associations.
new Component({ id: 'audit', chart, resources: 'kind: ConfigMap' });
// @ts-expect-error Raw emitter is not a component list.
void compileChartFiles(chart, undefined, () => [{ path: 'templates/raw.yaml', content: 'raw' }]);
// @ts-expect-error Unknown fields cannot be selected.
values.field('unknown');
// @ts-expect-error Raw function source is not a typed expression.
Expression.upper('lookup');

const createWidget = defineCustomResource(Widget, widgetOptions);
const native = new Chart(new App(), 'widgets');
const widget: Widget = createWidget(native, 'valid', { replicas: 1, message: 'data' });
void widget;
// @ts-expect-error Generated props retain their numeric type.
createWidget(native, 'invalid', { replicas: '1', message: 'data' });
// @ts-expect-error Additional untyped properties are not part of the constructor contract.
createWidget(native, 'extra', { replicas: 1, message: 'data', extra: true });
// @ts-expect-error The generic ApiObject constructor accepts untyped properties.
defineCustomResource(ApiObject, widgetOptions);

const configMap = new KubeConfigMap(native, 'config', { data: { message: 'default' } });
bindConfigMapData(configMap, 'message', literal('value'));
// @ts-expect-error Numeric expressions cannot bind string data.
bindConfigMapData(configMap, 'message', literal(42));
// @ts-expect-error Raw Go-template strings are not deferred expressions.
bindConfigMapData(configMap, 'message', '{{ .Values.message }}');

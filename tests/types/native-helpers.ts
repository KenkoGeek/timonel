import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Template,
  TemplateHelper,
  bindConfigMapHelper,
  bindConditionalConfigMapData,
  conditionResource,
  literal,
} from 'timonel';

const helper = new TemplateHelper<string>('fleet.helper', (arg) => [Template.emit(arg)]);
const numeric = new TemplateHelper<number>('fleet.numeric', (arg) => [Template.emit(arg)]);
const definition = new ChartDefinition({
  kind: 'library',
  metadata: { name: 'library', version: '1.0.0' },
  helpers: [helper.definition()],
});
const resources = new Chart(new App(), 'root');
const config = new KubeConfigMap(resources, 'config', {
  data: { text: 'default', choice: 'default' },
});
bindConfigMapHelper(config, 'text', helper, literal('data'));
bindConditionalConfigMapData(config, 'choice', literal(false), literal('a'), literal('b'));
conditionResource(config, literal(true));
Template.let(literal('value'), (arg) => [Template.block(helper, arg)]);
void definition;
// @ts-expect-error A numeric argument cannot satisfy the helper's string contract.
bindConfigMapHelper(config, 'text', helper, literal(42));
// @ts-expect-error Replacement helpers must have an identical input contract.
Template.block(helper, literal('value'), numeric);
// @ts-expect-error A resource condition requires a boolean expression.
conditionResource(config, literal('false'));
// @ts-expect-error Both branches must emit string values.
bindConditionalConfigMapData(config, 'choice', literal(true), literal('a'), literal(42));
new ChartDefinition({
  kind: 'library',
  metadata: { name: 'raw', version: '1.0.0' },
  // @ts-expect-error Raw helper definitions are not an authoring API.
  helpers: ['{{ define "raw" }}'],
});

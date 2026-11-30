import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiObject, App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Component,
  Template,
  TemplateHelper,
  Expression,
  TimonelError,
  bindConfigMapHelper,
  bindConditionalConfigMapData,
  conditionResource,
  compileChartDefinitions,
  compileChartFiles,
  compileCdk8sChart,
  literal,
  serializeTemplates,
} from 'timonel';
import { Widget, widgetOptions } from '../fixtures/native/custom-widget.ts';
import { defineCustomResource } from 'timonel';

function helper(name: string) {
  return new TemplateHelper<string>(name, (argument) => [Template.emit(argument)]);
}
function definition(
  name: string,
  declarations: readonly ReturnType<TemplateHelper<string>['definition']>[] = [],
  dependencies: readonly ChartDefinition[] = [],
) {
  return new ChartDefinition({
    kind: 'library',
    metadata: { name, version: '1.0.0' },
    helpers: declarations,
    dependencies: dependencies.map((chart) => ({ chart })),
  });
}

test('owns helper declarations and rejects duplicate global names across distinct charts', () => {
  const first = helper('fleet.duplicate');
  const second = helper('fleet.duplicate');
  assert.throws(
    () => definition('duplicates', [first.definition(), second.definition()]),
    TimonelError,
  );
  for (const value of [
    { name: 'fake.helper' },
    '{{ define "raw" }}',
    Object.create(Object.getPrototypeOf(first.definition())),
  ]) {
    assert.throws(() => Reflect.apply(definition, undefined, ['invalid', [value]]), TimonelError);
  }
  const left = definition('left', [first.definition()]);
  const right = definition('right', [second.definition()]);
  assert.throws(() => compileChartDefinitions(definition('root', [], [left, right])), TimonelError);
  const supplied = [first.definition()];
  const snapshotted = definition('snapshot', supplied);
  supplied.length = 0;
  assert.equal(snapshotted.helpers.length, 1);
  assert.ok(Object.isFrozen(snapshotted.helpers));
  assert.deepEqual(compileChartDefinitions(snapshotted), compileChartDefinitions(snapshotted));
});

test('rejects missing helper identities and lexical capture before Helm execution', async () => {
  const hidden = helper('fleet.hidden');
  const sameName = helper('fleet.hidden');
  const resources = new Chart(new App(), 'resources');
  const config = new KubeConfigMap(resources, 'config', { data: { text: 'placeholder' } });
  bindConfigMapHelper(config, 'text', hidden, literal('data'));
  await assert.rejects(compileCdk8sChart(resources), TimonelError);
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'root', version: '1.0.0' },
    helpers: [sameName.definition()],
  });
  await assert.rejects(
    compileChartFiles(root, undefined, [new Component({ id: 'root', chart: root, resources })]),
    TimonelError,
  );
  const unowned = new TemplateHelper<string>('fleet.unowned', (arg) => [hidden.invoke(arg)]);
  assert.throws(
    () => compileChartDefinitions(definition('unowned', [unowned.definition()])),
    TimonelError,
  );
  const captured: Expression<string>[] = [];
  const fragment = Template.let(literal('bound'), (arg) => {
    captured.push(arg);
    return [Template.emit(arg)];
  });
  const escaped = captured[0];
  assert.ok(escaped);
  assert.doesNotThrow(() => serializeTemplates([fragment]));
  assert.throws(() => serializeTemplates([fragment, Template.emit(escaped)]), TimonelError);
  assert.throws(() => Template.block(hidden, literal('arg'), sameName), TimonelError);
});

test('blocks forged helpers and template list accessors, ignores overridden invocation', async () => {
  const owned = helper('fleet.owned');
  const resources = new Chart(new App(), 'resources');
  const config = new KubeConfigMap(resources, 'config', { data: { text: 'placeholder' } });
  assert.throws(
    () =>
      Reflect.apply(bindConfigMapHelper, undefined, [
        config,
        'text',
        { invoke: () => Template.emit(literal('fake')) },
        literal('arg'),
      ]),
    TimonelError,
  );
  const original = Object.getOwnPropertyDescriptor(TemplateHelper.prototype, 'invoke');
  assert.ok(original);
  try {
    Object.defineProperty(TemplateHelper.prototype, 'invoke', {
      value: () => {
        throw Error('untrusted dispatch');
      },
    });
    bindConfigMapHelper(config, 'text', owned, literal('arg'));
  } finally {
    Object.defineProperty(TemplateHelper.prototype, 'invoke', original);
  }
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'root', version: '1.0.0' },
    helpers: [owned.definition()],
  });
  assert.ok(
    (
      await compileChartFiles(root, undefined, [
        new Component({ id: 'root', chart: root, resources }),
      ])
    ).some((file) => file.path === 'templates/resources.yaml'),
  );
  let accessed = false;
  const invalid: Template[] = [];
  Object.defineProperty(invalid, '0', {
    enumerable: true,
    get() {
      accessed = true;
      return Template.emit(literal('data'));
    },
  });
  assert.throws(() => serializeTemplates(invalid), TimonelError);
  assert.throws(() => Template.when(literal(true), invalid), TimonelError);
  assert.equal(accessed, false);
});

test('conditions never bypass typed resource admission or validation', async () => {
  const resources = new Chart(new App(), 'resources');
  const config = new KubeConfigMap(resources, 'config', { data: { text: 'placeholder' } });
  assert.throws(
    () => Reflect.apply(conditionResource, undefined, [config, '{{ true }}']),
    TimonelError,
  );
  conditionResource(config, literal(false));
  assert.throws(() => conditionResource(config, literal(true)), TimonelError);
  bindConditionalConfigMapData(config, 'absent', literal(false), literal('a'), literal('b'));
  await assert.rejects(compileCdk8sChart(resources), TimonelError);
  const custom = new Chart(new App(), 'custom');
  const create = defineCustomResource(Widget, widgetOptions);
  const invalid = create(custom, 'invalid', { replicas: -1, message: 'data' });
  conditionResource(invalid, literal(false));
  await assert.rejects(compileCdk8sChart(custom), TimonelError);
});

test('helper ownership cannot be bypassed by reusing one declaration in distinct charts', async () => {
  const shared = helper('fleet.shared');
  const left = definition('left', [shared.definition()]);
  const right = definition('right', [shared.definition()]);
  const root = definition('root', [], [left, right]);
  assert.throws(() => compileChartDefinitions(root), TimonelError);
  await assert.rejects(compileChartFiles(root), TimonelError);
  const another = helper('fleet.another');
  const files = compileChartDefinitions(
    definition('unique', [shared.definition(), another.definition()]),
  );
  const emitted = files.find((file) => file.path === 'templates/_timonel-helpers.tpl');
  assert.ok(emitted);
  const names = Array.from(
    emitted.content.matchAll(/define "(timonel\.native\.[0-9a-f]{64})"/g),
    (match) => match[1],
  );
  assert.equal(names.length, 2);
  assert.equal(new Set(names).size, 2);
  assert.deepEqual(
    compileChartDefinitions(definition('unique', [another.definition(), shared.definition()])),
    files,
  );
});

test('false resource conditions cannot conceal invalid identities or escaped bindings', async () => {
  const resources = new Chart(new App(), 'duplicates');
  const a = new KubeConfigMap(resources, 'first', { metadata: { name: 'duplicate' } });
  const b = new KubeConfigMap(resources, 'second', { metadata: { name: 'duplicate' } });
  conditionResource(a, literal(false));
  conditionResource(b, literal(false));
  await assert.rejects(compileCdk8sChart(resources), TimonelError);

  const untyped = new Chart(new App(), 'untyped');
  const generic = new ApiObject(untyped, 'generic', { apiVersion: 'v1', kind: 'ConfigMap' });
  conditionResource(generic, literal(false));
  await assert.rejects(compileCdk8sChart(untyped), TimonelError);

  const captured: Expression<boolean>[] = [];
  Template.let(literal(false), (binding) => {
    captured.push(binding);
    return [];
  });
  const escaped = captured[0];
  assert.ok(escaped);
  const lexical = new Chart(new App(), 'lexical');
  const invalid = new KubeConfigMap(lexical, 'config', { data: { message: 'default' } });
  conditionResource(invalid, escaped);
  await assert.rejects(compileCdk8sChart(lexical), TimonelError);
});

test('conditional fields and helper inputs reject escaped lexical bindings before rendering', async () => {
  const captured: Expression<string>[] = [];
  Template.let(literal('data'), (binding) => {
    captured.push(binding);
    return [];
  });
  const escaped = captured[0];
  assert.ok(escaped);
  const resources = new Chart(new App(), 'fields');
  const config = new KubeConfigMap(resources, 'config', { data: { message: 'default' } });
  bindConditionalConfigMapData(config, 'message', literal(false), escaped, literal('fallback'));
  conditionResource(config, literal(false));
  await assert.rejects(compileCdk8sChart(resources), TimonelError);

  const helperResources = new Chart(new App(), 'helper');
  const bound = new KubeConfigMap(helperResources, 'config', { data: { message: 'default' } });
  const declared = helper('fleet.lexical');
  bindConfigMapHelper(bound, 'message', declared, escaped);
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
    helpers: [declared.definition()],
  });
  await assert.rejects(
    compileChartFiles(root, undefined, [
      new Component({ id: 'fleet', chart: root, resources: helperResources }),
    ]),
    TimonelError,
  );
});

import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Component,
  Expression,
  Template,
  TemplateHelper,
  bindConfigMapHelper,
  bindConditionalConfigMapData,
  conditionResource,
  literal,
  valuesRef,
  type ChartValues,
} from 'timonel';

export type ProgramValues = {
  enabled: boolean;
  name: string;
  detail: string;
  workers: readonly { name: string; jobs: readonly string[] }[];
  labels: Readonly<Record<string, string>>;
  optional?: { text: string } | null;
};

export const initial = {
  enabled: true,
  name: 'Root',
  detail: '{{ fail "literal data" }}\nsecond line',
  workers: [
    { name: 'alpha', jobs: ['first', 'second'] },
    { name: 'beta', jobs: [] },
  ],
  labels: { z: 'last', a: 'first' },
  optional: { text: 'scope' },
} satisfies ProgramValues;

export const childDefaults = {
  enabled: false,
  name: 'Child',
  detail: 'child detail',
  workers: [],
  labels: {},
} satisfies ProgramValues;

export function nativeProgram() {
  const leaf = new TemplateHelper<string>('fleet.upper', (arg) => [
    Template.emit(Expression.upper(arg)),
  ]);
  const fallback = new TemplateHelper<string>('fleet.default', (arg) => [Template.emit(arg)]);
  const replacement = new TemplateHelper<string>('fleet.replacement', (arg) => [leaf.invoke(arg)]);
  const report = new TemplateHelper<ProgramValues>('fleet.report', (arg) => [
    Template.let(arg.field('name'), (name) => [
      Template.when(
        arg.field('enabled'),
        [
          Template.range(
            arg.field('workers'),
            (worker, index) => [
              Template.emit(index),
              leaf.invoke(worker.field('name')),
              Template.range(
                worker.field('jobs'),
                (job, jobIndex) => [
                  Template.emit(jobIndex),
                  Template.emit(job),
                  Template.emit(name),
                ],
                [Template.emit(literal('no-jobs'))],
              ),
            ],
            [Template.emit(literal('no-workers'))],
          ),
        ],
        [Template.emit(literal('disabled'))],
      ),
      Template.rangeMap(
        arg.field('labels'),
        (value, key) => [Template.emit(key), Template.emit(value)],
        [Template.emit(literal('no-labels'))],
      ),
      Template.with(
        arg.field('optional'),
        (scope) => [Template.emit(scope.field('text')), Template.emit(name)],
        [Template.emit(literal('no-scope'))],
      ),
      Template.block(fallback, name),
    ]),
  ]);
  const rootReport = new TemplateHelper<ProgramValues>('fleet.root-report', (arg) => [
    report.invoke(arg),
    Template.block(fallback, arg.field('name'), replacement),
  ]);
  const library = new ChartDefinition({
    kind: 'library',
    metadata: { name: 'shared', version: '1.0.0' },
    helpers: [leaf.definition(), fallback.definition(), report.definition()],
  });
  const worker = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: childDefaults,
    dependencies: [{ chart: library }],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    helpers: [rootReport.definition(), replacement.definition()],
    dependencies: [{ chart: library }, { chart: worker }],
    values: { ...initial, worker: childDefaults } satisfies ChartValues,
  });
  const app = new App();
  const rootResources = new Chart(app, 'root');
  const workerResources = new Chart(app, 'worker');
  const config = (scope: Chart, name: string) =>
    new KubeConfigMap(scope, name, {
      metadata: { name },
      data: { report: 'placeholder', choice: 'placeholder' },
    });
  const rootConfig = config(rootResources, 'root-config');
  const workerConfig = config(workerResources, 'worker-config');
  const values = valuesRef<ProgramValues>();
  bindConfigMapHelper(rootConfig, 'report', rootReport, values);
  bindConfigMapHelper(workerConfig, 'report', report, values);
  for (const resource of [rootConfig, workerConfig]) {
    bindConditionalConfigMapData(
      resource,
      'choice',
      values.field('enabled'),
      values.field('detail'),
      literal('fallback'),
    );
  }
  const optional = new KubeConfigMap(rootResources, 'optional', {
    metadata: { name: 'optional' },
    data: { message: 'enabled' },
  });
  const alternate = new KubeConfigMap(rootResources, 'alternate', {
    metadata: { name: 'alternate' },
    data: { message: 'disabled' },
  });
  conditionResource(optional, values.field('enabled'));
  conditionResource(alternate, Expression.not(values.field('enabled')));
  const components = [
    new Component({ id: 'fleet', chart: root, resources: rootResources }),
    new Component({ id: 'worker', chart: worker, resources: workerResources }),
  ];
  return { root, components, app, rootResources, workerResources };
}

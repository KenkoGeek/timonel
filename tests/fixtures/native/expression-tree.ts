import { Expression, Template, TemplateHelper, literal, valuesRef } from 'timonel';

/** Values contract for the deferred-expression integration fixture. */
export interface FixtureValues {
  enabled: boolean;
  name: string;
  count: number;
  zero: number;
  disabled: boolean;
  empty: string;
  nil: null;
  multiline: string;
  'odd.key': string;
  workers: readonly { name: string; queues: readonly string[] }[];
  labels: Readonly<Record<string, string>>;
  optional: { label: string } | null;
}

/** One program is rendered with several runtime values configurations. */
export function expressionTree(): readonly Template[] {
  const v = valuesRef<FixtureValues>();
  const uppercase = new TemplateHelper<string>('fleet.uppercase', (name) => [
    Template.emit(Expression.upper(name)),
  ]);
  const workerName = new TemplateHelper<{ name: string }>('fleet.worker-name', (worker) => [
    uppercase.invoke(worker.field('name')),
  ]);
  return [
    Template.emit(v.field('name')),
    Template.emit(v.field('count')),
    Template.emit(v.field('zero')),
    Template.emit(v.field('disabled')),
    Template.emit(v.field('empty')),
    Template.emit(v.field('nil')),
    Template.emit(v.field('multiline')),
    Template.emit(v.field('odd.key')),
    Template.emit(literal('literal {{ fail "injected" }}\n"\\😀')),
    Template.emit(literal(null)),
    Template.emit(Expression.lower(v.field('name'))),
    Template.emit(Expression.equal(v.field('name'), literal('FLEET'))),
    Template.when(
      v.field('enabled'),
      [
        Template.range(
          v.field('workers'),
          (worker, index) => [
            Template.emit(index),
            workerName.invoke(worker),
            Template.range(
              worker.field('queues'),
              (queue, qi) => [
                Template.emit(qi),
                Template.emit(queue),
                Template.emit(worker.field('name')),
                Template.emit(v.field('name')),
              ],
              [Template.emit(literal('empty-queues'))],
            ),
          ],
          [Template.emit(literal('empty-workers'))],
        ),
      ],
      [Template.emit(literal('disabled-branch'))],
    ),
    Template.rangeMap(
      v.field('labels'),
      (value, key) => [Template.emit(key), Template.emit(value)],
      [Template.emit(literal('empty-labels'))],
    ),
    Template.with(
      v.field('optional'),
      (scope) => [Template.emit(scope.field('label')), Template.emit(v.field('name'))],
      [Template.emit(literal('empty-optional'))],
    ),
    Template.emit(Expression.and(v.field('enabled'), Expression.not(v.field('disabled')))),
    Template.emit(Expression.or(v.field('enabled'), v.field('disabled'))),
    Template.emit(Expression.empty(v.field('empty'))),
    uppercase.invoke(v.field('name')),
    uppercase.invoke(literal('repeat')),
    new TemplateHelper<null>('fleet.null-value', (value) => [Template.emit(value)]).invoke(
      literal(null),
    ),
  ];
}

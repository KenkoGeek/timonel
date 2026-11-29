import { Expression, Template, literal, valuesRef, serializeTemplates } from 'timonel';

interface Values {
  enabled: boolean;
  count: number;
  name: string;
  items: readonly { name: string; nested: readonly number[] }[];
  labels: Readonly<Record<string, string>>;
  optional: { value: string } | null;
}

const values = valuesRef<Values>();
const name: Expression<string> = values.field('name');
const count: Expression<number> = values.field('count');
const fragments = [
  Template.emit(name),
  Template.when(values.field('enabled'), [Template.emit(count)]),
  Template.range(values.field('items'), (item, index) => {
    const typed: Expression<string> = item.field('name');
    const numeric: Expression<number> = index;
    return [
      Template.emit(typed),
      Template.emit(numeric),
      Template.range(item.field('nested'), (number) => [Template.emit(number)]),
    ];
  }),
  Template.rangeMap(values.field('labels'), (value, key) => [
    Template.emit(Expression.upper(value)),
    Template.emit(Expression.lower(key)),
  ]),
  Template.with(values.field('optional'), (scope) => [Template.emit(scope.field('value'))]),
  Template.emit(values.field('items').at(literal(0)).field('name')),
  Template.emit(Expression.equal(name, literal('test'))),
];
const output: string = serializeTemplates(fragments);
void output;

// @ts-expect-error Unknown values key.
values.field('unknown');
// @ts-expect-error Strings cannot be indexed by an object field.
name.field('length');
// @ts-expect-error Expressions are not JavaScript primitives.
const fake: string = name;
void fake;
// @ts-expect-error A numeric expression is not a boolean condition.
Template.when(count, []);
// @ts-expect-error The collection is not an array.
Template.range(name, () => []);
// @ts-expect-error Map keys must not be numbers.
Template.rangeMap(values.field('labels'), (_item, key: Expression<number>) => [Template.emit(key)]);
// @ts-expect-error Type signatures reject wrong function inputs.
Expression.upper(count);
// @ts-expect-error Comparing a string and number is invalid.
Expression.equal(name, count);
// @ts-expect-error Raw strings are not template fragments.
serializeTemplates(['{{ .Values.name }}']);
// @ts-expect-error Private constructor cannot accept arbitrary AST nodes.
new Expression<string>({ kind: 'values' });
// @ts-expect-error Private constructor cannot accept arbitrary template nodes.
new Template({ kind: 'emit', value: name.ast });

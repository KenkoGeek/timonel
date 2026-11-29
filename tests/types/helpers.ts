import {
  Expression,
  Template,
  TemplateHelper,
  compileTemplateProgram,
  literal,
  valuesRef,
} from 'timonel';

const values = valuesRef<{
  worker: { name: string; count: number };
  name: string;
  count: number;
}>();
const uppercase = new TemplateHelper<string>('fleet.uppercase', (name) => [
  Template.emit(Expression.upper(name)),
]);
const worker = new TemplateHelper<{ name: string; count: number }>('fleet.worker', (arg) => [
  uppercase.invoke(arg.field('name')),
  Template.emit(arg.field('count')),
]);
const program = compileTemplateProgram([
  worker.invoke(values.field('worker')),
  uppercase.invoke(literal('name')),
]);
const definitions: string = program.definitions;
const body: string = program.body;
void definitions;
void body;

// @ts-expect-error A numeric expression is not a string helper argument.
uppercase.invoke(values.field('count'));
// @ts-expect-error A scalar cannot replace the structured argument.
worker.invoke(values.field('name'));
// @ts-expect-error The argument is required.
uppercase.invoke();
// @ts-expect-error Helpers accept exactly one expression argument.
uppercase.invoke(literal('first'), literal('second'));
// @ts-expect-error A raw source string is not an expression.
uppercase.invoke('{{ .Values.name }}');
// @ts-expect-error A helper's argument contract is invariant.
const widened: TemplateHelper<string | number> = uppercase;
void widened;
new TemplateHelper<{ name: string }>('fleet.invalid-field', (arg) => {
  // @ts-expect-error Nonexistent argument field.
  return [Template.emit(arg.field('unknown'))];
});

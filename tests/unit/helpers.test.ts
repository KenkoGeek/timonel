import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Expression,
  Template,
  TemplateHelper,
  TimonelError,
  compileTemplateProgram,
  literal,
  serializeTemplates,
  valuesRef,
} from 'timonel';

test('compiles reusable nested helpers only once and separates definitions from body', () => {
  const make = () => {
    const inner = new TemplateHelper<string>('fleet.inner', (arg) => [
      Template.emit(Expression.upper(arg)),
    ]);
    const outer = new TemplateHelper<string>('fleet.outer', (arg) => [inner.invoke(arg)]);
    return [
      outer.invoke(literal('one')),
      outer.invoke(literal('two')),
      inner.invoke(literal('three')),
    ];
  };
  const program = compileTemplateProgram(make());
  assert.deepEqual(compileTemplateProgram(make()), program);
  assert.equal(program.definitions.split('{{ define "fleet.inner" }}').length, 2);
  assert.equal(program.definitions.split('{{ define "fleet.outer" }}').length, 2);
  assert.equal(program.body.split('{{ template "fleet.outer" ').length, 3);
  assert.doesNotMatch(program.body, /\{\{ define /);
  assert.equal(serializeTemplates(make()), program.definitions + program.body);
  assert.ok(Object.isFrozen(program));
});

test('rejects incompatible duplicate helper definitions', () => {
  const first = new TemplateHelper<string>('fleet.duplicate', (arg) => [Template.emit(arg)]);
  const second = new TemplateHelper<string>('fleet.duplicate', (arg) => [
    Template.emit(Expression.upper(arg)),
  ]);
  assert.throws(
    () => compileTemplateProgram([first.invoke(literal('a')), second.invoke(literal('b'))]),
    TimonelError,
  );
});

test('rejects invalid names, callback bodies, missing arguments and raw input', () => {
  for (const name of [
    '',
    'unqualified',
    'fleet..helper',
    'fleet.{{ fail "bad" }}',
    'fleet.helper\n',
    'x'.repeat(256),
  ]) {
    assert.throws(() => new TemplateHelper<string>(name, () => []), TimonelError);
  }
  const helper = new TemplateHelper<string>('fleet.valid', (arg) => [Template.emit(arg)]);
  for (const args of [[], [literal('a'), literal('b')], ['raw'], [{ ast: { kind: 'values' } }]]) {
    assert.throws(() => Reflect.apply(helper.invoke, helper, args), TimonelError);
  }
  assert.throws(
    () => Reflect.construct(TemplateHelper, ['fleet.invalid', () => ['raw']]),
    TimonelError,
  );
  assert.throws(() => Reflect.construct(TemplateHelper, ['fleet.invalid', null]), TimonelError);
});

test('helpers cannot implicitly capture chart root or caller range bindings', () => {
  const values = valuesRef<{ name: string; items: string[] }>();
  const rootCapture = new TemplateHelper<string>('fleet.root-capture', () => [
    Template.emit(values.field('name')),
  ]);
  assert.throws(() => compileTemplateProgram([rootCapture.invoke(literal('arg'))]), TimonelError);
  const invalid = Template.range(values.field('items'), (item) => {
    const capture = new TemplateHelper<string>('fleet.capture', () => [Template.emit(item)]);
    return [capture.invoke(item)];
  });
  assert.throws(() => compileTemplateProgram([invalid]), TimonelError);
  const valid = new TemplateHelper<string>('fleet.explicit', (arg) => [Template.emit(arg)]);
  assert.doesNotThrow(() =>
    compileTemplateProgram([
      Template.range(values.field('items'), (item) => [valid.invoke(item)]),
      valid.invoke(values.field('name')),
    ]),
  );
});

test('rejects escaped helper arguments and forged AST construction', () => {
  const captured: Expression<string>[] = [];
  const helper = new TemplateHelper<string>('fleet.escape', (arg) => {
    captured.push(arg);
    return [Template.emit(arg)];
  });
  const arg = captured[0];
  assert.ok(arg);
  assert.throws(
    () => compileTemplateProgram([helper.invoke(literal('ok')), Template.emit(arg)]),
    TimonelError,
  );
  assert.throws(() => Reflect.construct(Expression, [Symbol(), { kind: 'values' }]), TimonelError);
  assert.throws(
    () => Reflect.construct(Template, [Symbol(), { kind: 'emit', value: literal('bad').ast }]),
    TimonelError,
  );
  assert.deepEqual(Object.getOwnPropertySymbols(Expression), []);
  assert.deepEqual(Object.getOwnPropertySymbols(Template), []);
});

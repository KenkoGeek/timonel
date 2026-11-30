import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Expression,
  Template,
  TimonelError,
  literal,
  serializeTemplates,
  valuesRef,
} from 'timonel';
import { expressionTree } from '../fixtures/native/expression-tree.ts';

test('lowers typed expressions deterministically without evaluating values', () => {
  const first = serializeTemplates(expressionTree());
  assert.equal(first, serializeTemplates(expressionTree()));
  assert.match(first, /\$\.Values/);
  assert.match(first, /\{\{ range \$tl\d+, \$tl\d+ := /);
  assert.match(first, /\{\{ with \$tl/);
  assert.match(first, /\{\{ else \}\}/);
});

test('emits scalar and unusual-key literals as escaped data', () => {
  const v = valuesRef<{ 'a.b': string }>();
  assert.equal(
    serializeTemplates([Template.emit(v.field('a.b'))]),
    '{{ mustToJson (index $.Values "a.b") }}\n',
  );
  assert.equal(
    serializeTemplates([Template.emit(literal('a"\\b'))]),
    '{{ mustToJson "a\\"\\\\b" }}\n',
  );
  assert.equal(
    serializeTemplates([Template.emit(literal(null))]),
    '{{ mustToJson (index (dict) "nil") }}\n',
  );
});

test('rejects escaped lexical references, including sibling branches', () => {
  const v = valuesRef<{ items: string[] }>();
  const captured: Expression<string>[] = [];
  const fragment = Template.range(v.field('items'), (item) => {
    captured.push(item);
    return [Template.emit(item)];
  });
  const leaked = captured[0];
  assert.ok(leaked);
  assert.doesNotThrow(() => serializeTemplates([fragment]));
  assert.throws(() => serializeTemplates([Template.emit(leaked)]), TimonelError);
  assert.throws(() => serializeTemplates([fragment, Template.emit(leaked)]), TimonelError);
});

test('rejects non-finite and unsupported literals without interpreting source', () => {
  for (const value of [Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, undefined, {}, '\ud800']) {
    assert.throws(() => Reflect.apply(literal, undefined, [value]), TimonelError);
  }
});

test('fragments and nested syntax trees are immutable', () => {
  const body = [Template.emit(literal('before'))];
  const program = Template.when(literal(true), body);
  const original = serializeTemplates([program]);
  body.push(Template.emit(literal('after')));
  assert.equal(serializeTemplates([program]), original);
  assert.ok(Object.isFrozen(program));
  assert.ok(Object.isFrozen(program.ast));
  assert.equal(program.ast.kind, 'if');
  if (program.ast.kind === 'if') assert.ok(Object.isFrozen(program.ast.body));
});

test('rejects structural lookalikes and raw template input', () => {
  assert.throws(
    () => Reflect.apply(Template.emit, undefined, [{ ast: { kind: 'values' } }]),
    TimonelError,
  );
  assert.throws(
    () => Reflect.apply(serializeTemplates, undefined, [['{{ fail "injected" }}']]),
    TimonelError,
  );
  const sparse: Template[] = [];
  sparse.length = 1;
  assert.throws(() => serializeTemplates(sparse), TimonelError);
});

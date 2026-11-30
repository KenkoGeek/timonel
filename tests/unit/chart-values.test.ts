import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDocument } from 'yaml';
import { ChartDefinition, compileChartDefinitions, TimonelError, type ChartValues } from 'timonel';

function chart(values: ChartValues): ChartDefinition {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name: 'values-fixture', version: '1.0.0' },
    values,
  });
}

function invalidValues(values: unknown): void {
  assert.throws(
    () =>
      Reflect.construct(ChartDefinition, [
        {
          kind: 'application',
          metadata: { name: 'invalid-values', version: '1.0.0' },
          values,
        },
      ]),
    (error: unknown) => error instanceof TimonelError && error.diagnostic.code === 'INVALID_INPUT',
  );
}

const values = {
  yes: 'yes',
  on: 'on',
  no: 'no',
  off: 'off',
  date: '2026-11-29',
  octal: '0123',
  hexadecimal: '0xFF',
  scientific: '1e3',
  booleanString: 'false',
  nullString: 'null',
  empty: '',
  multiline: 'first\nsecond\n',
  escaped: 'a\\b\n\t"c"',
  unicode: 'café 雲 😀',
  literalTemplate: '{{ .Values.notAnExpression }}',
  zero: 0,
  enabled: false,
  nothing: null,
  decimal: 1.25,
  maximumSafeInteger: Number.MAX_SAFE_INTEGER,
  emptyMap: {},
  emptyList: [],
  nested: [{ yes: 'on', on: 'yes', enabled: false, count: 0 }, null, ['no', 'null']],
  global: { region: '01', enabled: true },
  tags: { yes: false, on: true },
} satisfies ChartValues;

for (const version of ['1.1', '1.2'] as const) {
  test(`preserves all YAML ${version} scalar types, keys and nested values`, () => {
    const artifact = compileChartDefinitions(chart(values));
    const file = artifact.find((entry) => entry.path === 'values.yaml');
    assert.ok(file);
    const document = parseDocument(file.content, { version, uniqueKeys: true });
    assert.deepEqual(document.errors, []);
    assert.deepEqual(document.toJS(), values);
  });
}

test('deep snapshots isolate caller mutation and freeze every container', () => {
  const original = {
    global: { region: 'original' },
    list: [{ count: 2 }],
    tags: { enabled: true },
  };
  const definition = chart(original);
  const before = compileChartDefinitions(definition);
  original.global.region = 'changed';
  const first = original.list[0];
  assert.ok(first);
  first.count = 99;
  original.list.push({ count: 4 });
  original.tags.enabled = false;
  assert.deepEqual(definition.values, {
    global: { region: 'original' },
    list: [{ count: 2 }],
    tags: { enabled: true },
  });
  assert.deepEqual(compileChartDefinitions(definition), before);
  assert.ok(Object.isFrozen(definition.values));
  assert.ok(Object.isFrozen(definition.values.global));
  assert.ok(Object.isFrozen(definition.values.tags));
  const list = definition.values.list;
  assert.ok(Array.isArray(list));
  assert.ok(Object.isFrozen(list));
  assert.ok(Object.isFrozen(list[0]));
  const item = list[0];
  assert.ok(item);
  assert.equal(Reflect.set(item, 'count', 100), false);
});

test('rejects cyclic data, sparse arrays and non-data objects', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const sparse = [1, 2];
  sparse.length = 3;
  for (const input of [
    null,
    { cyclic },
    { value: new Proxy({}, {}) },
    { sparse },
    { value: new Date() },
    { value: new Map() },
    { value: undefined },
    { value: () => 0 },
    { value: 1n },
    { value: Number.NaN },
    { value: Infinity },
    { value: Number.MAX_SAFE_INTEGER + 1 },
    { global: 'not-a-map' },
    { tags: { enabled: 'false' } },
  ])
    invalidValues(input);
});

test('rejects accessors without executing them', () => {
  let reads = 0;
  const data = {
    get secret() {
      reads += 1;
      return 'private';
    },
  };
  invalidValues(data);
  assert.equal(reads, 0);
});

test('shared noncyclic references are copied without YAML aliases', () => {
  const shared = { enabled: false, count: 0 };
  const original = { a: shared, b: shared };
  const definition = chart(original);
  assert.notEqual(definition.values.a, definition.values.b);
  const file = compileChartDefinitions(definition).find((entry) => entry.path === 'values.yaml');
  assert.ok(file);
  assert.doesNotMatch(file.content, /&a\d+|\*a\d+/);
  assert.deepEqual(parseDocument(file.content).toJS(), original);
});

test('deterministic output is independent of mapping insertion order', () => {
  const first = chart({ b: { y: 1, x: 2 }, a: [1, 2] });
  const second = chart({ a: [1, 2], b: { x: 2, y: 1 } });
  assert.deepEqual(compileChartDefinitions(first), compileChartDefinitions(second));
});

test('rejects ill-formed UTF-16 strings and keys before UTF-8 serialization', () => {
  for (const surrogate of [String.fromCharCode(0xd800), String.fromCharCode(0xdc00)]) {
    invalidValues({ value: surrogate });
    invalidValues({ [surrogate]: 'value' });
  }
  assert.equal(chart({ value: '😀' }).values.value, '😀');
});

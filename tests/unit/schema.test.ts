import assert from 'node:assert/strict';
import test from 'node:test';
import { ValueSchema, TimonelError, type DiagnosticCode } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';

const read = (value: object | boolean) => ValueSchema.read(Buffer.from(JSON.stringify(value)));
const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

test('records exact provenance and immutable nested typed properties', () => {
  const bytes = Buffer.from(
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      required: ['port'],
      properties: {
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        label: { type: ['string', 'null'] },
        hosts: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
    }),
  );
  const schema = ValueSchema.read(bytes);
  assert.equal(schema.provenance.digest, sha256(bytes));
  assert.equal(schema.complete, true);
  assert.equal(schema.root.kind, 'typed');
  if (schema.root.kind !== 'typed') assert.fail();
  assert.deepEqual(
    schema.root.properties.map((p) => [p.name, p.required]),
    [
      ['hosts', false],
      ['label', false],
      ['port', true],
    ],
  );
  assert.ok(Object.isFrozen(schema.root.properties));
  assert.deepEqual(schema.root.properties[2]?.schema, {
    kind: 'typed',
    pointer: '/properties/port',
    types: ['integer'],
    properties: [],
    additionalProperties: false,
    constraints: { minimum: 1, maximum: 65535 },
  });
});

test('resolves local escaped JSON pointers and nested references', () => {
  const schema = read({
    type: 'object',
    additionalProperties: false,
    properties: { x: { $ref: '#/definitions/a~1b~0c' } },
    definitions: {
      'a/b~c': { $ref: '#/definitions/leaf' },
      leaf: { type: 'string', minLength: 1 },
    },
  });
  assert.equal(schema.complete, true);
  assert.equal(schema.root.kind, 'typed');
  if (schema.root.kind === 'typed')
    assert.deepEqual(schema.root.properties[0]?.schema, {
      kind: 'typed',
      pointer: '/definitions/leaf',
      types: ['string'],
      properties: [],
      additionalProperties: false,
      constraints: { minLength: 1 },
    });
});

test('external and unresolved references remain unknown without exposing URI', () => {
  for (const ref of [
    'https://example.invalid/private?token=secret',
    'file:///etc/passwd',
    'other.json#/x',
    'urn:private',
  ]) {
    const schema = read({ $ref: ref });
    assert.deepEqual(schema.unknownRegions, [{ pointer: '', reason: 'external-reference' }]);
    assert.ok(!JSON.stringify(schema).includes(ref));
  }
  assert.equal(read({ $ref: '#/missing' }).unknownRegions[0]?.reason, 'unresolved-reference');
  assert.equal(read({ $ref: '#' }).unknownRegions[0]?.reason, 'recursive-reference');
  assert.equal(
    read({ $id: 'https://example.invalid', type: 'string' }).unknownRegions[0]?.reason,
    'unsupported-reference',
  );
});

test('marks open objects, unconstrained arrays, absent schemas and unsupported dialects', () => {
  assert.equal(ValueSchema.read().unknownRegions[0]?.reason, 'missing-schema');
  assert.equal(read(true).unknownRegions[0]?.reason, 'unconstrained');
  assert.equal(read(false).root.kind, 'never');
  assert.deepEqual(read({ type: 'object' }).unknownRegions, [
    { pointer: '/additionalProperties', reason: 'unconstrained' },
  ]);
  assert.deepEqual(read({ type: 'array' }).unknownRegions, [
    { pointer: '/items', reason: 'unconstrained' },
  ]);
  assert.equal(
    read({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' }).complete,
    false,
  );
  assert.equal(
    read({ type: 'string', format: 'email' }).unknownRegions[0]?.reason,
    'unsupported-keyword',
  );
});

test('retains union modes and rejects unsupported combined semantics', () => {
  for (const mode of ['anyOf', 'oneOf', 'allOf']) {
    const schema = read({ [mode]: [{ type: 'string' }, { type: 'null' }] });
    assert.equal(schema.root.kind, 'union');
    if (schema.root.kind === 'union') assert.equal(schema.root.mode, mode);
  }
  assert.equal(read({ type: 'string', oneOf: [{ type: 'string' }] }).complete, false);
});

test('rejects malformed JSON, duplicate keys and invalid supported keyword shapes', () => {
  for (const text of [
    'type: string',
    '{"type":"string","type":"number"}',
    '{"x":"\\uD800"}',
    '{"type":"array","minItems":-1}',
    '{"type":"string","pattern":"["}',
    '{"type":"number","multipleOf":0}',
    '{"type":["string","string"]}',
  ]) {
    assert.throws(() => ValueSchema.read(Buffer.from(text)), code('VALUE_SCHEMA_INVALID'));
  }
  assert.throws(() => ValueSchema.read(Buffer.alloc(1024 * 1024 + 1)), code('VALUE_SCHEMA_LIMIT'));
});

test('rejects false coverage from annotation pointers, scoped references and assertion siblings', () => {
  for (const input of [
    { $ref: '#/default', default: { type: 'string' } },
    {
      $ref: '#/definitions/scope/properties/child',
      definitions: {
        scope: {
          $id: 'https://elsewhere.invalid/schema',
          type: 'object',
          properties: { child: { type: 'string' } },
        },
      },
    },
    { $ref: '#/definitions/leaf', type: 'number', definitions: { leaf: { type: 'string' } } },
  ])
    assert.equal(read(input).complete, false);
  assert.equal(
    read({ $ref: '#/definitions/a%20b', definitions: { 'a b': { type: 'string' } } }).complete,
    true,
  );
  assert.equal(
    read({
      $ref: '#/definitions/union/anyOf/1',
      definitions: { union: { anyOf: [{ type: 'boolean' }, { type: 'string' }] } },
    }).complete,
    true,
  );
});

test('rejects invalid null property declarations and duplicate canonical enum entries', () => {
  for (const input of [
    { type: 'object', properties: null },
    { type: 'object', required: null },
    {
      type: 'object',
      enum: [
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ],
    },
  ])
    assert.throws(() => read(input), code('VALUE_SCHEMA_INVALID'));
  const schema = read({ type: 'string', enum: ['a', 'b'] });
  assert.ok(ValueSchema.is(schema));
  assert.equal(ValueSchema.is({ ...schema }), false);
  assert.throws(
    () => Reflect.construct(ValueSchema, [{}, schema.root, []]),
    code('VALUE_SCHEMA_INVALID'),
  );
});

test('reads a pinned chart schema through the verified offline cache', async (t) => {
  const { ChartCache, ChartLock, ResolvedChartSource } = await import('timonel');
  const { chartArchive } = await import('../fixtures/importer/archive.ts');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'timonel-schema-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const document = Buffer.from(
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: { name: { type: 'string' } },
    }),
  );
  const bytes = await chartArchive([{ name: 'worker/values.schema.json', content: document }]);
  const source = ResolvedChartSource.resolve(
    {
      kind: 'repository',
      repository: 'https://charts.example.invalid',
      name: 'worker',
      version: '1.2.3',
    },
    [{ name: 'worker', version: '1.2.3', digest: sha256(bytes) }],
  );
  const lock = await ChartLock.create(source, bytes);
  const cache = new ChartCache(root);
  await cache.put(lock, bytes);
  const cached = await cache.get(lock.digest);
  const schema = await ValueSchema.fromArchive(cached.readArchive(), cached.lock.source.digest);
  assert.equal(schema.provenance.digest, sha256(document));
  assert.equal(schema.complete, true);
  await assert.rejects(
    ValueSchema.fromArchive(bytes, sha256('wrong')),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  const without = await chartArchive();
  assert.equal(
    (await ValueSchema.fromArchive(without, sha256(without))).provenance.kind,
    'missing',
  );
});

test('certifies imported declaration fixtures against the actual schema reader and generator', async () => {
  const { readFile } = await import('node:fs/promises');
  const { generateValuesTypes, SupplementalContract, applySupplementalContracts, validateValues } =
    await import('timonel');
  const location = new URL('../fixtures/importer/values-types/', import.meta.url);
  const supported = ValueSchema.read(await readFile(new URL('supported.json', location)));
  const partial = ValueSchema.read(await readFile(new URL('partial.json', location)));
  const missing = ValueSchema.read();
  const contracted = applySupplementalContracts(partial, [
    SupplementalContract.read('/properties/future', Buffer.from('{"type":"boolean"}')),
  ]);
  const variants = [
    ['supported', supported, true],
    ['partial', partial, false],
    ['missing', missing, false],
    ['contracted', contracted, false],
  ] as const;
  for (const [name, schema, complete] of variants) {
    const generated = generateValuesTypes(schema);
    const expected = await readFile(new URL(name + '.d.ts', location), 'utf8');
    assert.equal(generated.declaration, expected, name);
    assert.equal(generated.complete, complete, name);
    assert.equal(generated.digest, sha256(expected));
  }
  assert.deepEqual(
    partial.unknownRegions.map((region) => region.reason),
    ['external-reference', 'unconstrained', 'unsupported-keyword'],
  );
  const values = {
    enabled: false,
    replicas: 0,
    mode: 'safe',
    endpoints: [{ name: 'api', port: 8080 }],
    labels: { team: 'infra' },
    target: null,
  };
  assert.equal((await validateValues(supported, values)).valid, true);
  for (const invalid of [
    { ...values, mode: 'other' },
    { ...values, labels: { team: 1 } },
    { ...values, note: undefined },
    { enabled: true },
  ]) {
    assert.equal((await validateValues(supported, invalid)).valid, false);
  }
  assert.equal((await validateValues(supported, { ...values, replicas: 11 })).valid, false);
  assert.equal(
    (await validateValues(supported, { ...values, endpoints: [{ name: 'api', port: '8080' }] }))
      .valid,
    false,
  );
  assert.equal((await validateValues(partial, { enabled: true })).valid, true);
  for (const unknown of [{ external: 'value' }, { unsupported: 'value' }]) {
    assert.equal((await validateValues(partial, { enabled: true, ...unknown })).outcome, 'blocked');
  }
  assert.equal(
    (await validateValues(partial, { enabled: true, future: false })).outcome,
    'blocked',
  );
  assert.equal((await validateValues(missing, {})).outcome, 'blocked');
  assert.equal((await validateValues(contracted, { enabled: true, future: false })).valid, true);
  assert.equal((await validateValues(contracted, { enabled: true, future: 'false' })).valid, false);
  assert.equal(
    (await validateValues(contracted, { enabled: true, external: 'value' })).outcome,
    'blocked',
  );
});

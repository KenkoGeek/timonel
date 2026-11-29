import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  SupplementalContract,
  applySupplementalContracts,
  ValueSchema,
  generateValuesTypes,
  validateValues,
  TimonelError,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';

const bytes = (schema: object | boolean) => Buffer.from(JSON.stringify(schema));
const read = (schema: object | boolean) => ValueSchema.read(bytes(schema));
const contract = (path: string, schema: object | boolean) =>
  SupplementalContract.read(path, bytes(schema));
const code = (expected: string) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

test('supplies missing root coverage without changing source provenance', async () => {
  const original = ValueSchema.read();
  const supplemental = contract('', {
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: { name: { type: 'string', minLength: 2 } },
  });
  const schema = applySupplementalContracts(original, [supplemental]);
  assert.equal(original.complete, false);
  assert.equal(schema.complete, true);
  assert.equal(schema.provenance.kind, 'missing');
  assert.deepEqual(schema.provenance.supplemental, [{ pointer: '', digest: supplemental.digest }]);
  assert.equal((await validateValues(schema, { name: 'ok' })).valid, true);
  assert.equal((await validateValues(schema, { name: 'x' })).valid, false);
  assert.equal((await validateValues(schema, { name: 'ok', extra: true })).valid, false);
  assert.equal((await validateValues(original, { name: 'ok' })).outcome, 'blocked');
  assert.ok(Object.isFrozen(schema.provenance.supplemental));
});

test('fills only declared unknown regions, preserves original constraints and evidence order', async () => {
  const original = read({
    type: 'object',
    additionalProperties: false,
    required: ['port', 'labels', 'items'],
    properties: {
      port: { type: 'integer', minimum: 1024 },
      labels: { type: 'object' },
      items: { type: 'array' },
      future: {},
    },
  });
  const labels = contract('/properties/labels/additionalProperties', { type: 'string' });
  const items = contract('/properties/items/items', { type: 'integer', minimum: 1 });
  const schema = applySupplementalContracts(original, [labels, items]);
  const reverse = applySupplementalContracts(original, [items, labels]);
  assert.deepEqual(schema.provenance, reverse.provenance);
  assert.equal(schema.provenance.digest, original.provenance.digest);
  assert.deepEqual(schema.unknownRegions, [
    { pointer: '/properties/future', reason: 'unconstrained' },
  ]);
  const good = { port: 8080, labels: { team: 'ops' }, items: [1, 2] };
  assert.equal((await validateValues(schema, good)).valid, true);
  assert.equal((await validateValues(schema, { ...good, port: 80 })).valid, false);
  assert.equal((await validateValues(schema, { ...good, labels: { team: 1 } })).valid, false);
  assert.equal((await validateValues(schema, { ...good, items: [0] })).valid, false);
  assert.equal((await validateValues(schema, { ...good, future: true })).outcome, 'blocked');
  assert.throws(
    () => applySupplementalContracts(schema, [labels]),
    code('SUPPLEMENTAL_CONTRACT_INVALID'),
  );
  assert.throws(
    () => applySupplementalContracts(original, [contract('/properties/port', { type: 'string' })]),
    code('SUPPLEMENTAL_CONTRACT_INVALID'),
  );
});

test('rejects incomplete supplemental schemas and unsafe original unknown constraints', () => {
  assert.throws(() => contract('', { type: 'object' }), code('SUPPLEMENTAL_CONTRACT_UNSAFE'));
  for (const source of [
    { $ref: 'https://example.invalid/schema' },
    { minimum: 3 },
    { type: 'string', format: 'email' },
    { oneOf: [true, { type: 'string' }] },
  ]) {
    const original = read(source);
    const region = original.unknownRegions[0];
    assert.ok(region);
    assert.throws(
      () => applySupplementalContracts(original, [contract(region.pointer, { type: 'string' })]),
      code('SUPPLEMENTAL_CONTRACT_UNSAFE'),
    );
  }
  assert.throws(
    () => contract('/bad~2', { type: 'string' }),
    code('SUPPLEMENTAL_CONTRACT_INVALID'),
  );
  const valid = contract('', { type: 'string' });
  assert.throws(
    () => applySupplementalContracts(ValueSchema.read(), [valid, valid]),
    code('SUPPLEMENTAL_CONTRACT_INVALID'),
  );
  assert.throws(
    () => Reflect.construct(SupplementalContract, [Symbol(), '', valid.schema, 1]),
    code('SUPPLEMENTAL_CONTRACT_INVALID'),
  );
});

test('shared local definitions are contracted consistently and preserve source digest', async () => {
  const original = read({
    type: 'object',
    additionalProperties: false,
    required: ['a', 'b'],
    properties: { a: { $ref: '#/definitions/x' }, b: { $ref: '#/definitions/x' } },
    definitions: { x: true },
  });
  const document = bytes({ type: 'boolean' });
  const supplemental = SupplementalContract.read('/definitions/x', document);
  assert.equal(supplemental.digest, sha256(document));
  const schema = applySupplementalContracts(original, [supplemental]);
  assert.equal(schema.complete, true);
  assert.equal((await validateValues(schema, { a: true, b: false })).valid, true);
  assert.equal((await validateValues(schema, { a: true, b: 'false' })).valid, false);
});

test('generated declarations compile real positive and negative consumers', async (t) => {
  const original = read({
    type: 'object',
    additionalProperties: false,
    required: ['known', 'extra'],
    properties: {
      known: { type: 'integer' },
      extra: true,
      unknown: true,
    },
  });
  const schema = applySupplementalContracts(original, [
    contract('/properties/extra', {
      type: 'object',
      additionalProperties: false,
      required: ['enabled'],
      properties: { enabled: { type: 'boolean' } },
    }),
  ]);
  const directory = await mkdtemp(join(process.cwd(), '.tmp-contract-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'values.d.ts'), generateValuesTypes(schema).declaration);
  await writeFile(
    join(directory, 'consumer.ts'),
    `import type {Values} from './values.js';
const valid:Values={known:1,extra:{enabled:true}};
// @ts-expect-error uncovered field
const unknown:Values={...valid,unknown:true};
// @ts-expect-error incorrect supplemental type
const invalid:Values={...valid,extra:{enabled:'yes'}};
// @ts-expect-error original field remains typed
const original:Values={...valid,known:'1'};
void [unknown,invalid,original];
`,
  );
  execFileSync(
    'pnpm',
    [
      'exec',
      'tsc',
      '--ignoreConfig',
      '--strict',
      '--noEmit',
      '--exactOptionalPropertyTypes',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      join(directory, 'consumer.ts'),
    ],
    { timeout: 30000 },
  );
});

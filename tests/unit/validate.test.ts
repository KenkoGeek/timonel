import assert from 'node:assert/strict';
import test from 'node:test';
import { ValueSchema, validateValues } from 'timonel';

const schema = (input: object | boolean) => ValueSchema.read(Buffer.from(JSON.stringify(input)));
const validate = (input: object | boolean, value: unknown) => validateValues(schema(input), value);

test('validates exact numeric constraints and decimal multipleOf', async () => {
  const input = { type: 'number', minimum: 0, exclusiveMaximum: 1, multipleOf: 0.1 };
  assert.equal((await validate(input, 0.3)).valid, true);
  for (const value of [-0.1, 1, 0.31, '0.3', null])
    assert.equal((await validate(input, value)).valid, false);
  assert.equal((await validate({ type: 'integer' }, 1.5)).valid, false);
  assert.equal(
    (await validate({ type: 'number', exclusiveMinimum: 1, maximum: 2 }, 2)).valid,
    true,
  );
});

test('validates required fields, nullable values, and additional property schemas', async () => {
  const input = {
    type: 'object',
    required: ['name'],
    properties: { name: { type: ['string', 'null'] } },
    additionalProperties: { type: 'integer' },
  };
  assert.equal((await validate(input, { name: null, count: 2 })).valid, true);
  const missing = await validate(input, { count: 2 });
  assert.equal(missing.valid, false);
  assert.equal(missing.issues[0]?.instancePointer, '/name');
  assert.equal(missing.issues[0]?.keyword, 'required');
  assert.equal((await validate(input, { name: 'ok', count: '2' })).valid, false);
  const closed = await validate(
    { ...input, additionalProperties: false },
    { name: 'ok', 'a/b~c': 1 },
  );
  assert.equal(closed.issues[0]?.instancePointer, '/a~1b~0c');
  assert.equal(closed.issues[0]?.keyword, 'additionalProperties');
});

test('checks Unicode length, regex patterns, array length, uniqueness and compound equality', async () => {
  assert.equal((await validate({ type: 'string', minLength: 1, maxLength: 1 }, '😀')).valid, true);
  assert.equal((await validate({ type: 'string', pattern: 'es' }, 'expression')).valid, true);
  assert.equal((await validate({ type: 'string', pattern: '^a+$' }, 'bbb')).valid, false);
  const items = { type: 'object', additionalProperties: { type: 'integer' } };
  const arr = { type: 'array', items, minItems: 1, maxItems: 2, uniqueItems: true };
  assert.equal((await validate(arr, [{ a: 1, b: 2 }])).valid, true);
  const duplicate = await validate(arr, [
    { a: 1, b: 2 },
    { b: 2, a: 1 },
  ]);
  assert.equal(duplicate.issues[0]?.keyword, 'uniqueItems');
  assert.equal((await validate(arr, [])).valid, false);
  assert.equal((await validate(arr, [{ a: 1 }, { a: 2 }, { a: 3 }])).valid, false);
  assert.equal(
    (
      await validate(
        { type: 'object', additionalProperties: { type: 'integer' }, const: { a: 1, b: 2 } },
        { b: 2, a: 1 },
      )
    ).valid,
    true,
  );
});

test('evaluates exact oneOf and complete allOf and anyOf semantics', async () => {
  const branches = [{ type: 'number' }, { type: 'integer' }];
  assert.equal((await validate({ oneOf: branches }, 1.2)).valid, true);
  assert.equal((await validate({ oneOf: branches }, 1)).valid, false);
  assert.equal((await validate({ oneOf: branches }, '1')).valid, false);
  assert.equal((await validate({ anyOf: branches }, 1)).valid, true);
  assert.equal((await validate({ allOf: branches }, 1.2)).valid, false);
  assert.equal((await validate({ allOf: branches }, 1)).valid, true);
  assert.equal((await validate(false, null)).valid, false);
});

test('blocks unknown configured regions and uncertain exclusive unions', async () => {
  const open = { type: 'object', properties: { known: { type: 'string' } } };
  assert.equal((await validate(open, { known: 'ok' })).valid, true);
  assert.equal((await validate(open, { untyped: 'private-value' })).outcome, 'blocked');
  const unknown = await validate(
    { oneOf: [{ type: 'string' }, { $ref: 'https://example.invalid/secret' }] },
    'private-value',
  );
  assert.equal(unknown.outcome, 'blocked');
  assert.ok(!JSON.stringify(unknown).includes('private-value'));
  assert.ok(!JSON.stringify(unknown).includes('example.invalid'));
  assert.equal((await validate({ anyOf: [{ type: 'string' }, true] }, 'ok')).valid, true);
  assert.equal((await validate({ allOf: [{ type: 'string' }, true] }, 'ok')).outcome, 'blocked');
});

test('rejects hostile input without executing accessors, and freezes provenance and issues', async () => {
  let called = false;
  const input = Object.defineProperty({}, 'value', {
    enumerable: true,
    get() {
      called = true;
      return 'secret';
    },
  });
  const s = schema({ type: 'object', additionalProperties: false });
  const result = await validateValues(s, input);
  assert.equal(called, false);
  assert.equal(result.valid, false);
  assert.equal(result.issues[0]?.code, 'VALUE_VALIDATION_INPUT');
  assert.equal(result.provenance, s.provenance);
  assert.ok(
    Object.isFrozen(result) && Object.isFrozen(result.issues) && Object.isFrozen(result.issues[0]),
  );
  assert.equal((await validateValues(s, new Proxy({}, {}))).valid, false);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.equal((await validateValues(s, cycle)).valid, false);
  assert.equal(
    (await validate({ type: 'string' }, 'x'.repeat(1024 * 1024 + 1))).outcome,
    'blocked',
  );
});

test('terminates catastrophic regex evaluation at the worker deadline', async () => {
  const result = await validate({ type: 'string', pattern: '^(a+)+$' }, 'a'.repeat(100) + '!');
  assert.equal(result.valid, false);
  assert.equal(result.issues[0]?.code, 'VALUE_VALIDATION_LIMIT');
});

test('bounds repeated diagnostic pointers and issue amplification', async () => {
  const key = 'x'.repeat(140_000);
  const closed = { type: 'object', additionalProperties: false };
  const result = await validate({ allOf: [closed, closed] }, { [key]: 'value' });
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.issues[0]?.code, 'VALUE_VALIDATION_LIMIT');
  assert.equal(result.issues[0]?.instancePointer, '');
  assert.ok(JSON.stringify(result).length < 1024);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateValuesTypes, ValueSchema, TimonelError } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';

const read = (schema: object) => ValueSchema.read(Buffer.from(JSON.stringify(schema)));

test('generates deterministic declarations for nested objects, arrays, nullable types and literals', () => {
  const properties = {
    mode: { type: 'string', enum: ['fast', 'safe'] },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    hosts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: { name: { type: 'string' }, weight: { type: ['number', 'null'] } },
      },
    },
    secret: { $ref: '#/definitions/secret' },
  };
  const schema = read({
    type: 'object',
    additionalProperties: false,
    required: ['mode', 'port', 'hosts'],
    properties,
    definitions: { secret: { type: 'string' } },
  });
  const first = generateValuesTypes(schema);
  const second = generateValuesTypes(
    read({
      type: 'object',
      additionalProperties: false,
      required: ['hosts', 'port', 'mode'],
      properties: Object.fromEntries(Object.entries(properties).reverse()),
      definitions: { secret: { type: 'string' } },
    }),
  );
  assert.equal(first.declaration, second.declaration);
  assert.equal(first.digest, sha256(first.declaration));
  assert.ok(first.complete && Object.isFrozen(first));
  assert.match(first.declaration, /export type Values = \{/);
  assert.match(first.declaration, /readonly "mode": \(string & \("fast" \| "safe"\)\)/);
  assert.match(first.declaration, /readonly "secret"\?: string/);
});

test('blocks unknown regions, missing schemas and unresolved union intersections', () => {
  assert.match(generateValuesTypes(ValueSchema.read()).declaration, /export type Values = never;/);
  const schema = read({
    type: 'object',
    additionalProperties: false,
    properties: {
      external: { $ref: 'https://example.invalid/private' },
      safe: { type: 'boolean' },
    },
  });
  const result = generateValuesTypes(schema);
  assert.equal(result.complete, false);
  assert.deepEqual(result.unknownRegions, schema.unknownRegions);
  assert.match(result.declaration, /readonly "external"\?: never/);
  assert.ok(!result.declaration.includes('https://'));
  for (const mode of ['oneOf', 'allOf'])
    assert.match(
      generateValuesTypes(read({ [mode]: [{ type: 'string' }, true] })).declaration,
      /export type Values = never;/,
    );
  assert.throws(
    () => Reflect.apply(generateValuesTypes, undefined, [{ root: schema.root }]),
    (error) => error instanceof TimonelError && error.diagnostic.code === 'INVALID_INPUT',
  );
});

test('compiles valid and invalid consumers against actual generated TypeScript declarations', async (t) => {
  const directory = await mkdtemp(join(process.cwd(), '.tmp-generated-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = read({
    type: 'object',
    additionalProperties: false,
    required: ['mode', 'port', 'hosts', 'variant', 'intersection', 'labels'],
    properties: {
      mode: { type: 'string', enum: ['fast', 'safe'] },
      port: { type: 'integer' },
      hosts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: { name: { type: 'string' }, weight: { type: ['number', 'null'] } },
        },
      },
      variant: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      intersection: {
        allOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['a'],
            properties: { a: { type: 'string' }, b: { type: 'boolean' } },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['b'],
            properties: { a: { type: 'string' }, b: { type: 'boolean' } },
          },
        ],
      },
      labels: { type: 'object', additionalProperties: { type: 'string' } },
      blocked: { $ref: 'file:///private' },
      'quoted"\nkey': { type: 'string' },
      optional: { type: 'boolean' },
    },
  });
  await writeFile(join(directory, 'values.d.ts'), generateValuesTypes(schema).declaration);
  await writeFile(
    join(directory, 'consumer.ts'),
    `import type { Values } from './values.js';
import { ChartDefinition, valuesRef, type ChartValues } from 'timonel';
const valid: Values = {
 mode:'fast',port:8080,hosts:[{name:'a',weight:null}],variant:null,
 intersection:{a:'x',b:true},labels:{team:'infra'},'quoted"\\nkey':'safe',
};
const native: ChartValues = valid;
const chart = new ChartDefinition({kind:'application',metadata:{name:'typed',version:'1.0.0'},values:valid});
const port = valuesRef<Values>().field('port');
void [native,chart,port];
// @ts-expect-error invalid enum member
const wrongEnum: Values = {...valid,mode:'unsafe'};
// @ts-expect-error required property
const missing: Values = {mode:'fast'};
// @ts-expect-error nested item
const wrongItem: Values = {...valid,hosts:[{name:3}]};
// @ts-expect-error unknown region
const unknown: Values = {...valid,blocked:'secret'};
// @ts-expect-error optional does not imply undefined
const wrongOptional: Values = {...valid,optional:undefined};
// @ts-expect-error typed additional properties
const wrongMap: Values = {...valid,labels:{team:42}};
// @ts-expect-error intersection requires both branches
const wrongIntersection: Values = {...valid,intersection:{a:'x'}};
// @ts-expect-error readonly array
valid.hosts.push({name:'b'});
void [wrongEnum,missing,wrongItem,unknown,wrongOptional,wrongMap,wrongIntersection];
`,
  );
  execFileSync(
    'pnpm',
    [
      'exec',
      'tsc',
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--exactOptionalPropertyTypes',
      '--noUncheckedIndexedAccess',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      '--types',
      'node',
      join(directory, 'consumer.ts'),
    ],
    { cwd: process.cwd(), encoding: 'utf8', timeout: 30000 },
  );
});

test('compound const and enum never introduce unknown object properties', () => {
  const result = generateValuesTypes(
    read({
      type: 'object',
      properties: { known: { type: 'string' } },
      const: { known: 'x', hidden: 'not configurable' },
    }),
  );
  assert.equal(result.complete, false);
  assert.ok(!result.declaration.includes('hidden'));
  assert.ok(!result.declaration.includes('not configurable'));
});

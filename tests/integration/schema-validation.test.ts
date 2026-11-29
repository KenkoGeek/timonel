import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { TimonelError, ValueSchema, validateValues } from 'timonel';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { sha256 } from '../../dist/compiler/digest.js';

test('matches certified Helm 4 Draft 7 acceptance for supported constraints', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const helm = await HelmEngine.verify(executable);
  const directory = await mkdtemp(join(tmpdir(), 'timonel-schema-parity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const chart = join(directory, 'worker');
  await mkdir(join(chart, 'templates'), { recursive: true });
  await writeFile(join(chart, 'Chart.yaml'), 'apiVersion: v2\nname: worker\nversion: 1.0.0\n');
  await writeFile(join(chart, 'values.yaml'), '{}\n');
  await writeFile(
    join(chart, 'templates', 'config.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: worker\ndata:\n  probe: "ok"\n',
  );
  const document = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    required: ['port', 'ratio', 'name', 'mode', 'choice', 'labels', 'items', 'both'],
    properties: {
      port: { type: 'integer', minimum: 1, maximum: 65535 },
      ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.1 },
      name: { $ref: '#/definitions/name' },
      mode: { type: 'string', enum: ['fast', 'safe'] },
      nullable: { type: ['string', 'null'] },
      choice: { oneOf: [{ type: 'number' }, { type: 'integer' }] },
      either: { anyOf: [{ type: 'string' }, { type: 'boolean' }] },
      both: {
        allOf: [
          { type: 'number', minimum: 1 },
          { type: 'number', maximum: 3 },
        ],
      },
      labels: {
        type: 'object',
        minProperties: 1,
        maxProperties: 2,
        additionalProperties: { type: 'string' },
      },
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: { id: { type: 'integer' } },
        },
      },
    },
    definitions: { name: { type: 'string', minLength: 2, maxLength: 8, pattern: '^[a-z]+$' } },
  };
  const bytes = Buffer.from(JSON.stringify(document));
  await writeFile(join(chart, 'values.schema.json'), bytes);
  const schema = ValueSchema.read(bytes);
  assert.ok(schema.complete);
  assert.equal(schema.provenance.digest, sha256(bytes));
  const valid = {
    port: 8080,
    ratio: 0.3,
    name: 'worker',
    mode: 'fast',
    nullable: null,
    choice: 1.5,
    either: true,
    both: 2,
    labels: { team: 'infra' },
    items: [{ id: 1 }, { id: 2 }],
  };
  const cases: readonly [string, object, boolean][] = [
    ['valid', valid, true],
    ['nullable string', { ...valid, nullable: 'yes' }, true],
    ['numeric boundary', { ...valid, port: 65535, both: 3 }, true],
    ['string alternative', { ...valid, either: 'yes' }, true],
    [
      'required',
      Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'port')),
      false,
    ],
    ['integer', { ...valid, port: 1.5 }, false],
    ['minimum', { ...valid, port: 0 }, false],
    ['maximum', { ...valid, port: 65536 }, false],
    ['exclusive minimum', { ...valid, ratio: 0 }, false],
    ['exclusive maximum', { ...valid, ratio: 1 }, false],
    ['multipleOf', { ...valid, ratio: 0.31 }, false],
    ['minLength', { ...valid, name: 'a' }, false],
    ['maxLength', { ...valid, name: 'toolongname' }, false],
    ['pattern', { ...valid, name: 'Worker' }, false],
    ['enum', { ...valid, mode: 'other' }, false],
    ['nullable type', { ...valid, nullable: 5 }, false],
    ['oneOf overlap', { ...valid, choice: 1 }, false],
    ['oneOf no match', { ...valid, choice: 'x' }, false],
    ['anyOf no match', { ...valid, either: 1 }, false],
    ['allOf', { ...valid, both: 4 }, false],
    ['closed object', { ...valid, extra: true }, false],
    ['typed additional property', { ...valid, labels: { team: 1 } }, false],
    ['minProperties', { ...valid, labels: {} }, false],
    ['maxProperties', { ...valid, labels: { a: 'a', b: 'b', c: 'c' } }, false],
    ['minItems', { ...valid, items: [] }, false],
    ['maxItems', { ...valid, items: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] }, false],
    ['uniqueItems', { ...valid, items: [{ id: 1 }, { id: 1 }] }, false],
    ['items', { ...valid, items: [{ id: '1' }] }, false],
  ];
  const env = {
    HOME: directory,
    KUBECONFIG: join(directory, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(directory, 'cache'),
    HELM_CONFIG_HOME: join(directory, 'config'),
    HELM_DATA_HOME: join(directory, 'data'),
  };
  const valuesPath = join(directory, 'case.json');
  const args = ['template', 'worker', chart, '--dry-run=client', '--values', valuesPath];
  for (const [label, values, expected] of cases) {
    const result = await validateValues(schema, values);
    assert.equal(result.valid, expected, 'Timonel: ' + label);
    await writeFile(valuesPath, JSON.stringify(values));
    if (expected) {
      const rendered = await helm.run({ args, cwd: directory, env });
      assert.match(rendered.stdout, /kind: ConfigMap/, label);
    } else {
      await assert.rejects(
        helm.run({ args, cwd: directory, env }),
        (error: unknown) =>
          error instanceof TimonelError && error.diagnostic.code === 'HELM_PROCESS_FAILED',
        label,
      );
      // Test-only control: prove the same input renders when Helm schema
      // validation is disabled. Product code never uses this flag.
      const control = await helm.run({
        args: [...args, '--skip-schema-validation'],
        cwd: directory,
        env,
      });
      assert.match(control.stdout, /kind: ConfigMap/, label);
    }
  }
});

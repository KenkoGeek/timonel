import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySupplementalContracts,
  CapabilityProfile,
  ChartDefinition,
  compile,
  compileChartFiles,
  SupplementalContract,
  TimonelError,
  ValueSchema,
  type DiagnosticCode,
} from 'timonel';
import { composeMixedChart } from '../../dist/compiler/chart.js';
import { readRigDefinition } from '../../dist/compiler/rig.js';
import { sha256 } from '../../dist/compiler/digest.js';

const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;
const bytes = (value: object) => Buffer.from(JSON.stringify(value));
function root(schema?: ValueSchema) {
  return new ChartDefinition({
    kind: 'application',
    metadata: { name: 'schema', version: '1.0.0' },
    values: { message: 'ok' },
    ...(schema === undefined ? {} : { valuesSchema: schema }),
  });
}

test('native schemas retain exact original bytes independently of the input buffer', async () => {
  const input = Buffer.from(
    '{\n  "type":"object",\n  "additionalProperties":false,\n  "properties":{"message":{"$ref":"#/definitions/message"}},\n  "definitions":{"message":{"type":"string"}}\n}\n',
  );
  const original = Buffer.from(input);
  const schema = ValueSchema.read(input);
  input.fill(0);
  const files = await compileChartFiles(root(schema));
  const emitted = files.find((file) => file.path === 'values.schema.json');
  assert.ok(emitted && 'content' in emitted);
  assert.deepEqual(Buffer.from(emitted.content), original);
  assert.equal(schema.provenance.digest, sha256(original));
  assert.equal(sha256(emitted.content), schema.provenance.digest);
});

test('native schema packaging fails before lowering for incomplete, derived or externally resolving contracts', async () => {
  const unknown = ValueSchema.read(
    bytes({ type: 'object', additionalProperties: false, properties: { message: true } }),
  );
  const derived = applySupplementalContracts(unknown, [
    SupplementalContract.read('/properties/message', bytes({ type: 'string' })),
  ]);
  assert.equal(derived.complete, true);
  const external = ValueSchema.read(
    bytes({
      type: 'object',
      additionalProperties: false,
      properties: { message: { type: 'string' } },
      definitions: { unused: { $ref: 'https://example.invalid/schema.json' } },
    }),
  );
  assert.equal(external.complete, true);
  for (const [schema, expected] of [
    [unknown, 'CHART_NATIVE_VALUES_BLOCKED'],
    [derived, 'CHART_NATIVE_VALUES_BLOCKED'],
    [external, 'INSPECT_SCHEMA_EXTERNAL_REFERENCE'],
  ] as const) {
    let emitted = false;
    await assert.rejects(
      composeMixedChart(
        root(schema),
        () => {
          emitted = true;
          return [];
        },
        undefined,
        '/nonexistent/helm',
      ),
      code(expected),
    );
    assert.equal(emitted, false);
  }
});

test('explicit effective mode rejects invalid engine arguments and library roots before execution', async () => {
  for (const invalid of ['', 'relative/helm', '/bad\0helm', 42]) {
    await assert.rejects(
      Reflect.apply(compile, undefined, [root(), { capabilities, helmExecutable: invalid }]),
      code('INVALID_INPUT'),
    );
    assert.throws(
      () => readRigDefinition({ chart: root(), capabilities, helmExecutable: invalid }),
      code('INVALID_INPUT'),
    );
  }
  await assert.rejects(
    compile(root(), { capabilities, helmExecutable: '/nonexistent/helm' }),
    code('HELM_ENGINE_INTEGRITY_FAILED'),
  );
  const library = new ChartDefinition({
    kind: 'library',
    metadata: { name: 'library', version: '1.0.0' },
  });
  await assert.rejects(
    compile(library, { capabilities, helmExecutable: '/nonexistent/helm' }),
    code('CHART_NATIVE_VALUES_BLOCKED'),
  );
  let accessed = false;
  await assert.rejects(
    compile(root(), {
      capabilities,
      get helmExecutable() {
        accessed = true;
        return '/nonexistent/helm';
      },
    }),
    code('INVALID_INPUT'),
  );
  assert.equal(accessed, false);
});

test('effective validation bounds logical alias expansion before invoking Helm', async () => {
  let chart = root();
  for (let index = 0; index < 14; index++) {
    chart = new ChartDefinition({
      kind: 'umbrella',
      metadata: { name: 'level-' + index, version: '1.0.0' },
      dependencies: [
        { chart, alias: 'left' },
        { chart, alias: 'right' },
      ],
    });
  }
  await assert.rejects(
    compile(chart, { capabilities, helmExecutable: '/nonexistent/helm' }),
    code('CHART_ARCHIVE_LIMIT'),
  );
});

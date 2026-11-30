import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { parse, parseAllDocuments } from 'yaml';
import {
  bindConfigMapData,
  ChartDefinition,
  Component,
  compileChartFiles,
  generateValuesTypes,
  TimonelError,
  ValueSchema,
  validateValues,
  valuesRef,
  type ChartValues,
} from 'timonel';

const childProperties = {
  message: { type: 'string' },
  count: { type: 'integer', minimum: 0, maximum: 9 },
  labels: { type: 'object', additionalProperties: { type: 'string' } },
  global: {
    type: 'object',
    additionalProperties: false,
    properties: {
      region: { type: 'string' },
      team: { type: 'string' },
    },
  },
};
const childDocument = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'count', 'labels'],
  properties: childProperties,
};
const document = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['message', 'count', 'enabled', 'items', 'labels', 'mode', 'variant'],
  properties: {
    message: { type: 'string' },
    count: { type: 'integer', minimum: 0, maximum: 9 },
    enabled: { type: 'boolean' },
    optional: { type: ['string', 'null'] },
    absent: { type: 'string' },
    items: {
      type: 'array',
      uniqueItems: true,
      maxItems: 3,
      items: { type: 'integer', minimum: 0 },
    },
    labels: { type: 'object', additionalProperties: { type: 'string' } },
    mode: { type: 'string', enum: ['safe', 'fast'] },
    variant: {
      oneOf: [
        { type: 'string', pattern: '^[a-z]+$' },
        { type: 'integer', minimum: 0 },
      ],
    },
    global: childProperties.global,
    primary: { type: 'object', additionalProperties: false, properties: childProperties },
    secondary: { type: 'object', additionalProperties: false, properties: childProperties },
  },
};
const schemaBytes = Buffer.from(JSON.stringify(document));
const childSchemaBytes = Buffer.from(JSON.stringify(childDocument));
const schema = ValueSchema.read(schemaBytes);
const defaults = {
  message: 'original',
  count: 2,
  enabled: true,
  optional: 'remove-me',
  items: [1, 2],
  labels: { keep: 'one', replace: 'old' },
  mode: 'safe',
  variant: 'text',
  global: { region: 'root' },
  primary: { message: 'first', count: 3, global: { team: 'primary' } },
  secondary: { message: 'second' },
} satisfies ChartValues;
const overlay = {
  message: '',
  count: 0,
  enabled: false,
  optional: null,
  items: [],
  labels: { replace: 'new' },
  mode: 'fast',
  variant: 0,
  global: { region: 'overlay' },
  primary: { count: 0 },
} satisfies ChartValues;

const childDefaults = {
  message: 'child-default',
  count: 1,
  labels: { local: 'child' },
  global: { region: 'child', team: 'child' },
} satisfies ChartValues;

// Test-only independent Helm oracle; never used by production authoring.
const probe = [
  'apiVersion: v1',
  'kind: ConfigMap',
  'metadata:',
  '  name: {{ .Chart.Name }}-values',
  'data:',
  '  effective: {{ mustToJson .Values | quote }}',
  '',
].join('\n');

async function put(root: string, file: string, content: string | Uint8Array): Promise<void> {
  const destination = join(root, file);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

function decoded(text: string): Map<string, unknown> {
  const results = new Map<string, unknown>();
  for (const doc of parseAllDocuments(text)) {
    assert.deepEqual(doc.errors, []);
    const value: unknown = doc.toJS();
    if (value === null) continue;
    assert.ok(
      value &&
        typeof value === 'object' &&
        'metadata' in value &&
        value.metadata &&
        typeof value.metadata === 'object' &&
        'name' in value.metadata &&
        typeof value.metadata.name === 'string' &&
        'data' in value &&
        value.data &&
        typeof value.data === 'object',
    );
    const data = value.data;
    const name = value.metadata.name;
    assert.ok(!results.has(name), name);
    if ('effective' in data) {
      assert.equal(typeof data.effective, 'string');
      results.set(name, JSON.parse(String(data.effective)));
    } else results.set(name, data);
  }
  return results;
}

test('HC03 native defaults and environment overlays match independent Helm values and typed resources', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-values-parity-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, {
      cwd: base,
      env,
      encoding: 'utf8',
      timeout: 30000,
    });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  assert.ok(schema.complete);
  const declarations = generateValuesTypes(schema);
  assert.equal(declarations.complete, true);
  assert.deepEqual(generateValuesTypes(ValueSchema.read(schemaBytes)), declarations);

  const app = new App();
  const rootResources = new Chart(app, 'root');
  const config = new KubeConfigMap(rootResources, 'message', {
    metadata: { name: 'root-message' },
    data: { message: 'placeholder' },
  });
  bindConfigMapData(config, 'message', valuesRef<{ message: string }>().field('message'));

  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: childDefaults,
    valuesSchema: ValueSchema.read(childSchemaBytes),
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    values: defaults,
    valuesSchema: schema,
    dependencies: [
      { chart: child, alias: 'primary' },
      { chart: child, alias: 'secondary' },
    ],
  });
  const components = [new Component({ id: 'fleet', chart: root, resources: rootResources })];
  const native = join(base, 'native', 'fleet');
  const ref = join(base, 'reference', 'fleet');
  const files = await compileChartFiles(root, overlay, components, helm);
  assert.deepEqual(await compileChartFiles(root, overlay, components), files);
  for (const file of files) {
    assert.ok('content' in file);
    await put(native, file.path, file.content);
  }
  assert.deepEqual(root.values, defaults);
  assert.deepEqual(child.values, childDefaults);
  const authored: unknown = parse(await readFile(join(native, 'values.yaml'), 'utf8'));
  assert.equal((await validateValues(schema, authored)).valid, true);

  assert.deepEqual(authored, {
    message: '',
    count: 0,
    enabled: false,
    optional: null,
    items: [],
    labels: { keep: 'one', replace: 'new' },
    mode: 'fast',
    variant: 0,
    global: { region: 'overlay' },
    primary: { message: 'first', count: 0, global: { team: 'primary' } },
    secondary: { message: 'second' },
  });
  assert.equal((await root.validate()).valid, true);

  // Independent chart and explicitly authored YAML, not generated compiler files.
  await put(
    ref,
    'Chart.yaml',
    [
      'apiVersion: v2',
      'name: fleet',
      'version: 1.0.0',
      'type: application',
      'dependencies:',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: primary',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: secondary',
      '',
    ].join('\n'),
  );
  await put(
    ref,
    'values.yaml',
    [
      'message: ""',
      'count: 0',
      'enabled: false',
      'optional: null',
      'items: []',
      'labels: {keep: one, replace: new}',
      'mode: fast',
      'variant: 0',
      'global: {region: overlay}',
      'primary: {message: first, count: 0, global: {team: primary}}',
      'secondary: {message: second}',
      '',
    ].join('\n'),
  );
  await put(ref, 'charts/worker/Chart.yaml', 'apiVersion: v2\nname: worker\nversion: 1.0.0\n');
  await put(
    ref,
    'charts/worker/values.yaml',
    [
      'message: child-default',
      'count: 1',
      'labels: {local: child}',
      'global: {region: child, team: child}',
      '',
    ].join('\n'),
  );
  // The independently authored reference uses the same explicit schema contract.
  // The native schemas must be exactly the compiler's packaged documents.
  assert.deepEqual(await readFile(join(native, 'values.schema.json')), schemaBytes);
  assert.deepEqual(
    await readFile(join(native, 'charts/worker/values.schema.json')),
    childSchemaBytes,
  );
  await put(ref, 'values.schema.json', schemaBytes);
  await put(ref, 'charts/worker/values.schema.json', childSchemaBytes);
  await put(
    ref,
    'templates/message.yaml',
    [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: root-message',
      'data:',
      '  message: {{ .Values.message | quote }}',
      '',
    ].join('\n'),
  );
  for (const chart of [native, ref]) {
    // Instrumentation only: raw Helm probes are confined to the test materializer.
    await put(chart, 'templates/probe.yaml', probe);
    await put(chart, 'charts/worker/templates/probe.yaml', probe);
    assert.match(run('lint', chart, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  }
  const render = (chart: string, ...args: string[]) =>
    decoded(
      run('template', 'fleet', chart, '--dry-run=client', '--kube-version', '1.35.0', ...args),
    );
  const effective = render(native);
  assert.equal(effective.size, 4);
  assert.deepEqual(effective, render(ref));
  assert.deepEqual(effective.get('root-message'), { message: '' });
  assert.deepEqual(effective.get('primary-values'), {
    message: 'first',
    count: 0,
    labels: { local: 'child' },
    global: { region: 'overlay', team: 'primary' },
  });
  assert.deepEqual(effective.get('secondary-values'), {
    message: 'second',
    count: 1,
    labels: { local: 'child' },
    global: { region: 'overlay', team: 'child' },
  });
  const rootValues = effective.get('fleet-values');
  assert.equal((await validateValues(schema, rootValues)).valid, true);
  assert.ok(child.valuesSchema);
  for (const alias of ['primary', 'secondary']) {
    assert.equal(
      (await validateValues(child.valuesSchema, effective.get(alias + '-values'))).valid,
      true,
    );
  }
  assert.ok(rootValues && typeof rootValues === 'object');
  assert.ok(!Object.hasOwn(rootValues, 'optional'));
  assert.ok(!Object.hasOwn(rootValues, 'absent'));
  assert.ok('count' in rootValues && 'enabled' in rootValues && 'items' in rootValues);
  assert.equal(rootValues.count, 0);
  assert.equal(rootValues.enabled, false);
  assert.deepEqual(rootValues.items, []);

  const valuesFile = join(base, 'deploy-values.json');
  for (const deploy of [
    {
      message: '{{ fail "data" }}\nsecond',
      count: 9,
      enabled: true,
      items: [0, 3],
      optional: 'restored',
      variant: 'other',
    },
    { message: '', labels: { replace: 'deployed' }, primary: { message: 'runtime', count: 2 } },
  ]) {
    await writeFile(valuesFile, JSON.stringify(deploy));
    assert.deepEqual(render(native, '-f', valuesFile), render(ref, '-f', valuesFile));
  }
  // Rebuild the independently authored reference defaults so each negative
  // case has the same lower-priority inputs as compileChartFiles(root, invalid).
  await put(
    ref,
    'values.yaml',
    [
      'message: original',
      'count: 2',
      'enabled: true',
      'optional: remove-me',
      'items: [1, 2]',
      'labels: {keep: one, replace: old}',
      'mode: safe',
      'variant: text',
      'global: {region: root}',
      'primary: {message: first, count: 3, global: {team: primary}}',
      'secondary: {message: second}',
      '',
    ].join('\n'),
  );
  const negativeCases = [
    ['minimum', { count: -1 }],
    ['integer', { count: 1.5 }],
    ['enum', { mode: 'bad' }],
    ['oneOf/pattern', { variant: 'INVALID' }],
    ['uniqueItems', { items: [1, 1] }],
    ['maxItems', { items: [0, 1, 2, 3] }],
    ['map value type', { labels: { replace: 42 } }],
    ['additionalProperties', { unknown: true }],
    ['required null/deletion', { message: null }],
    ['nested maximum', { primary: { count: 10 } }],
  ] as const satisfies readonly (readonly [string, ChartValues])[];
  for (const [label, invalid] of negativeCases) {
    await assert.rejects(
      compileChartFiles(root, invalid, components),
      (error: unknown) =>
        error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED',
      label,
    );
    await writeFile(valuesFile, JSON.stringify(invalid));
    assert.throws(
      () => render(ref, '-f', valuesFile),
      (error: unknown) =>
        error instanceof Error &&
        'status' in error &&
        error.status === 1 &&
        'stderr' in error &&
        typeof error.stderr === 'string' &&
        error.stderr.includes("values don't meet the specifications of the schema(s)"),
      label,
    );
    await assert.rejects(
      compileChartFiles(root, invalid, components, helm),
      (error: unknown) =>
        error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED',
      label,
    );
    assert.throws(
      () => render(native, '-f', valuesFile),
      /values don't meet the specifications of the schema\(s\)/,
      label,
    );
    t.diagnostic(
      'Rejected by authoring validator, effective validator, native and reference Helm schemas: ' +
        label,
    );
  }
  // Compare a real -f environment overlay with the compiled (baked) overlay.
  await writeFile(valuesFile, JSON.stringify(overlay));
  assert.deepEqual(render(ref, '-f', valuesFile), effective);
  run('package', native, '--destination', base);
  assert.deepEqual(render(join(base, 'fleet-1.0.0.tgz')), effective);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { parseAllDocuments } from 'yaml';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  Component,
  compile,
  compileChartFiles,
  rigChart,
  TimonelError,
  ValueSchema,
  type ChartValues,
} from 'timonel';

import { readChartArchive } from '../../dist/importer/archive.js';
import { sha256 } from '../../dist/compiler/digest.js';

const globalSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { region: { type: 'string' }, team: { type: 'string' } },
};
const settingsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { zone: { type: 'string' }, retries: { type: 'integer', minimum: 0 } },
};
const exportSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    defaults: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sharedName: { type: 'string' },
        exportedFlag: { type: 'boolean' },
      },
    },
  },
};
const workerProperties = {
  enabled: { type: 'boolean' },
  count: { type: 'integer', minimum: 0 },
  optional: { type: 'string' },
  global: globalSchema,
  settings: settingsSchema,
  exports: exportSchema,
};
const workerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['count'],
  properties: workerProperties,
};
const aliasSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...workerProperties,
    count: { type: 'integer' },
    optional: { type: ['string', 'null'] },
  },
};
const fleetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['sharedName', 'exportedFlag', 'imported'],
  properties: {
    sharedName: { type: 'string' },
    exportedFlag: { type: 'boolean' },
    imported: settingsSchema,
    global: globalSchema,
    tags: { type: 'object', additionalProperties: { type: 'boolean' } },
    primary: aliasSchema,
    secondary: aliasSchema,
  },
};
function bytes(schema: object): Buffer {
  return Buffer.from(JSON.stringify(schema, null, 2) + '\n');
}
const defaults = {
  global: { region: 'parent' },
  tags: { workers: false },
  primary: { enabled: true, count: 0, optional: null, global: { team: 'primary' } },
  secondary: { enabled: false, count: -1 },
  sharedName: 'parent-name',
  imported: { zone: 'parent-zone' },
} satisfies ChartValues;

function definitions(values: ChartValues = defaults) {
  const worker = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: {
      enabled: true,
      count: 2,
      optional: 'worker-default',
      global: { region: 'child', team: 'worker' },
      settings: { zone: 'worker-zone', retries: 2 },
      exports: { defaults: { sharedName: 'exported-name', exportedFlag: true } },
    },
    valuesSchema: ValueSchema.read(bytes(workerSchema)),
  });
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    values,
    valuesSchema: ValueSchema.read(bytes(fleetSchema)),
    dependencies: [
      {
        chart: worker,
        alias: 'primary',
        conditions: ['primary.enabled'],
        tags: ['workers'],
        importValues: ['defaults', { child: 'settings', parent: 'imported' }],
      },
      { chart: worker, alias: 'secondary', conditions: ['secondary.enabled'], tags: ['workers'] },
    ],
  });
}

const probe =
  'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name }}\ndata:\n  values: {{ mustToJson .Values | quote }}\n';
async function put(root: string, file: string, content: string | Uint8Array) {
  const target = join(root, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}
function rendered(text: string): Map<string, unknown> {
  const result = new Map<string, unknown>();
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
        typeof value.data === 'object' &&
        'values' in value.data &&
        typeof value.data.values === 'string',
    );
    assert.ok(!result.has(value.metadata.name));
    result.set(value.metadata.name, JSON.parse(value.data.values));
  }
  return result;
}
async function environment(t: TestContext) {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-effective-'));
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
    execFileSync(helm, args, { env, cwd: base, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const render = (path: string, ...extra: string[]) =>
    rendered(
      run('template', 'fleet', path, '--dry-run=client', '--kube-version', '1.35.0', ...extra),
    );
  return { helm, base, run, render };
}
function blocked(error: unknown): boolean {
  return error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED';
}
function schemaError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'status' in error &&
    error.status === 1 &&
    'stderr' in error &&
    typeof error.stderr === 'string' &&
    error.stderr.includes("values don't meet the specifications of the schema(s)")
  );
}

test('native packaged schemas validate Helm aliases, globals, imports and disabled dependencies', async (t) => {
  const { helm, base, run, render } = await environment(t);
  const root = definitions();
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const options = { capabilities, helmExecutable: helm };
  assert.equal(
    (await root.validate()).valid,
    false,
    'required imports are absent before coalescence',
  );
  await assert.rejects(compileChartFiles(root), TimonelError);
  const artifact = await buildArtifact(root, options);
  assert.deepEqual(await buildArtifact(root, options), artifact);
  const native = join(base, 'native', 'fleet');
  const reference = join(base, 'reference', 'fleet');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    await put(native, file.path, file.content);
  }
  assert.deepEqual(await readFile(join(native, 'values.schema.json')), bytes(fleetSchema));
  assert.deepEqual(
    await readFile(join(native, 'charts/worker/values.schema.json')),
    bytes(workerSchema),
  );
  assert.equal(artifact.manifest.locks.length, 0);
  // Independent authoring, with the same declared contract. Probe templates
  // are test-only observation and do not enter the production metadata gate.
  await put(
    reference,
    'Chart.yaml',
    [
      'apiVersion: v2',
      'name: fleet',
      'version: 1.0.0',
      'dependencies:',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: primary',
      '  condition: primary.enabled',
      '  tags: [workers]',
      '  import-values: [defaults, {child: settings, parent: imported}]',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: secondary',
      '  condition: secondary.enabled',
      '  tags: [workers]',
      '',
    ].join('\n'),
  );
  await put(
    reference,
    'values.yaml',
    [
      'global: {region: parent}',
      'tags: {workers: false}',
      'primary: {enabled: true, count: 0, optional: null, global: {team: primary}}',
      'secondary: {enabled: false, count: -1}',
      'sharedName: parent-name',
      'imported: {zone: parent-zone}',
      '',
    ].join('\n'),
  );
  await put(
    reference,
    'charts/worker/Chart.yaml',
    'apiVersion: v2\nname: worker\nversion: 1.0.0\n',
  );
  await put(
    reference,
    'charts/worker/values.yaml',
    [
      'enabled: true',
      'count: 2',
      'optional: worker-default',
      'global: {region: child, team: worker}',
      'settings: {zone: worker-zone, retries: 2}',
      'exports: {defaults: {sharedName: exported-name, exportedFlag: true}}',
      '',
    ].join('\n'),
  );
  await put(reference, 'values.schema.json', bytes(fleetSchema));
  await put(reference, 'charts/worker/values.schema.json', bytes(workerSchema));
  for (const chart of [native, reference]) {
    await put(chart, 'templates/probe.yaml', probe);
    await put(chart, 'charts/worker/templates/probe.yaml', probe);
  }
  const actual = render(native);
  assert.deepEqual(actual, render(reference));
  assert.deepEqual([...actual.keys()].sort(), ['fleet', 'primary']);
  const primary = actual.get('primary');
  assert.deepEqual(primary, {
    enabled: true,
    count: 0,
    // Helm 4.3.2's import-values processing reintroduces this default
    // after the null entry has been removed. The independent reference
    // chart must produce the same result.
    optional: 'worker-default',
    global: { region: 'parent', team: 'primary' },
    settings: { zone: 'worker-zone', retries: 2 },
    exports: { defaults: { sharedName: 'exported-name', exportedFlag: true } },
  });
  const effective = actual.get('fleet');
  assert.ok(effective && typeof effective === 'object');
  assert.ok('exportedFlag' in effective && 'sharedName' in effective && 'imported' in effective);
  assert.equal(effective.exportedFlag, true);
  assert.equal(effective.sharedName, 'parent-name');
  assert.deepEqual(effective.imported, { zone: 'parent-zone', retries: 2 });
  const overridePath = join(base, 'overrides.json');
  const enable = { secondary: { enabled: true, count: 4 }, global: { region: 'override' } };
  await writeFile(overridePath, JSON.stringify(enable));
  const both = render(native, '-f', overridePath);
  assert.deepEqual(both, render(reference, '-f', overridePath));
  assert.deepEqual([...both.keys()].sort(), ['fleet', 'primary', 'secondary']);
  assert.ok((await compile(root, { ...options, overlay: enable })).files.length > 0);
  for (const invalid of [
    { secondary: { enabled: true } },
    { primary: { enabled: false } },
    { primary: { count: -1 } },
    { global: { region: 42 } },
    { imported: { retries: -1 } },
  ] satisfies readonly ChartValues[]) {
    await assert.rejects(compile(root, { ...options, overlay: invalid }), blocked);
    await writeFile(overridePath, JSON.stringify(invalid));
    assert.throws(() => render(native, '-f', overridePath), schemaError);
    assert.throws(() => render(reference, '-f', overridePath), schemaError);
  }
  // A compile-time overlay is baked into values.yaml. Under import-values,
  // Helm 4.3.2 can restore a deleted child default in this profile. Compare
  // independently authored *baked* metadata, not a different CLI -f input.
  const bakedNull = await compile(root, { ...options, overlay: { primary: { count: null } } });
  const bakedPath = join(base, 'baked', 'fleet');
  for (const file of bakedNull.files) {
    assert.ok('content' in file);
    await put(bakedPath, file.path, file.content);
  }
  await put(bakedPath, 'templates/probe.yaml', probe);
  await put(bakedPath, 'charts/worker/templates/probe.yaml', probe);
  const referenceValues = await readFile(join(reference, 'values.yaml'), 'utf8');
  await put(
    reference,
    'values.yaml',
    referenceValues.replace('enabled: true, count: 0,', 'enabled: true, count: null,'),
  );
  const baked = render(bakedPath);
  assert.deepEqual(baked, render(reference));
  const bakedPrimary = baked.get('primary');
  assert.ok(bakedPrimary && typeof bakedPrimary === 'object' && 'count' in bakedPrimary);
  assert.equal(bakedPrimary.count, 2);
  await put(reference, 'values.yaml', referenceValues);
  // A deployment-time null override is a separate Helm input path.
  await writeFile(overridePath, JSON.stringify({ primary: { count: null } }));
  assert.throws(() => render(native, '-f', overridePath), schemaError);
  assert.throws(() => render(reference, '-f', overridePath), schemaError);
  run('package', native, '--destination', base);
  const packed = join(base, 'fleet-1.0.0.tgz');
  assert.deepEqual(render(packed), actual);
  const archiveBytes = await readFile(packed);
  const archive = await readChartArchive(archiveBytes, sha256(archiveBytes));
  for (const [path, expected] of [
    ['values.schema.json', bytes(fleetSchema)],
    ['charts/worker/values.schema.json', bytes(workerSchema)],
  ] as const) {
    const file = archive.files.find((entry) => entry.path === path);
    assert.ok(file, path);
    assert.deepEqual(Buffer.from(file.read()), expected, path);
  }
  await writeFile(overridePath, JSON.stringify({ secondary: { enabled: true } }));
  assert.throws(() => render(packed, '-f', overridePath), schemaError);
});

test('required nullable defaults cannot bypass effective validation or publish an artifact', async (t) => {
  const { helm, base } = await environment(t);
  const schema = ValueSchema.read(
    bytes({
      type: 'object',
      additionalProperties: false,
      required: ['nullable'],
      properties: { nullable: { type: ['null', 'string'] } },
    }),
  );
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'nullable', version: '1.0.0' },
    values: { nullable: null },
    valuesSchema: schema,
  });
  assert.equal((await root.validate()).valid, true);
  const chart = new Chart(new App(), 'nullable');
  new KubeConfigMap(chart, 'probe', { data: { test: 'synthetic' } });
  let synthesis = 0;
  chart.node.addValidation({
    validate: () => {
      synthesis++;
      return [];
    },
  });
  const options = {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    helmExecutable: helm,
    components: [new Component({ id: 'nullable', chart: root, resources: chart })],
  };
  await assert.rejects(compile(root, options), blocked);
  assert.equal(synthesis, 0);
  await mkdir(join(base, 'artifacts'));
  await assert.rejects(rigChart(root, options, { project: base, directory: 'artifacts' }), blocked);
  assert.equal(synthesis, 0);
  const { readdir } = await import('node:fs/promises');
  assert.deepEqual(await readdir(join(base, 'artifacts')), []);
  const valid = await compile(root, { ...options, overlay: { nullable: 'present' } });
  assert.ok(valid.files.some((file) => file.path === 'templates/resources.yaml'));
  assert.equal(synthesis, 1);
});

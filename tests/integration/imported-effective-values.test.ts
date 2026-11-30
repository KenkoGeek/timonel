import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { parseAllDocuments, stringify } from 'yaml';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  compileChartFiles,
  importChart,
  TimonelError,
  type ChartFile,
  type ChartValues,
  type ImportedChart,
} from 'timonel';
import type { ImportedChartFile } from '../../dist/compiler/imported-dependencies.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { projectImportedValues } from '../../dist/integrations/helm/imported-values-projection.js';
import { tarBytes } from '../fixtures/importer/archive.ts';

const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const global = {
  type: 'object',
  additionalProperties: false,
  properties: { region: string, team: string },
};
const leafProperties = { identity: string, count: integer, global, optional: string };
const leafSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['identity', 'count'],
  properties: leafProperties,
};
const table = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...leafProperties,
    count: { type: 'integer' },
    optional: { type: ['string', 'null'] },
  },
};
const workerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['identity', 'count'],
  properties: {
    identity: string,
    count: integer,
    enabled: { type: 'boolean' },
    explode: { type: 'boolean' },
    global,
    queue: table,
    store: table,
    exports: {
      type: 'object',
      additionalProperties: false,
      properties: {
        defaults: {
          type: 'object',
          additionalProperties: false,
          properties: { flag: { type: 'boolean' } },
        },
      },
    },
    settings: { type: 'object', additionalProperties: false, properties: { retries: integer } },
  },
};
const probe =
  'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Values.identity | quote }}\ndata:\n  values: {{ mustToJson .Values | quote }}\n';
const workerTemplate =
  '{{ if .Values.explode }}{{ fail "opaque template executed" }}{{ end }}\n' + probe;
const workerMetadata = [
  'apiVersion: v2',
  'name: worker',
  'version: 1.0.0',
  'dependencies:',
  '- {name: queue, version: 1.0.0, repository: ""}',
  '- {name: store, version: 1.0.0, repository: ""}',
  '',
].join('\n');
const workerDefaults = {
  identity: 'worker',
  count: 2,
  enabled: true,
  explode: false,
  global: { region: 'worker', team: 'worker' },
  queue: {},
  store: {},
  exports: { defaults: { flag: true } },
  settings: { retries: 2 },
};
function leaf(name: string, includeSchema = true) {
  return [
    {
      name: name + '/Chart.yaml',
      content: '\uFEFFapiVersion: v2\nname: ' + name + '\nversion: 1.0.0\n',
    },
    {
      name: name + '/values.yaml',
      content:
        '\uFEFF' +
        stringify({
          identity: name,
          count: 3,
          optional: 'leaf-default',
          global: { region: 'leaf', team: 'leaf' },
        }),
    },
    ...(includeSchema
      ? [{ name: name + '/values.schema.json', content: JSON.stringify(leafSchema) }]
      : []),
    { name: name + '/templates/probe.yaml', content: probe },
  ];
}
async function archive(includeSchema = true) {
  const packed = gzipSync(await tarBytes(leaf('queue', includeSchema)));
  return gzipSync(
    await tarBytes([
      { name: 'worker/Chart.yaml', content: '\uFEFF' + workerMetadata },
      { name: 'worker/values.yaml', content: '\uFEFF' + stringify(workerDefaults) },
      { name: 'worker/values.schema.json', content: JSON.stringify(workerSchema) },
      { name: 'worker/templates/probe.yaml', content: workerTemplate },
      { name: 'worker/charts/queue-1.0.0.tgz.prov', content: 'opaque provenance' },
      { name: 'worker/charts/_hidden/values.schema.json', content: 'not a loaded chart schema' },
      { name: 'worker/charts/.hidden/Chart.yaml', content: 'not loaded' },
      { name: 'worker/charts/store/unused.prov', content: 'opaque nested provenance' },
      { name: 'worker/charts/queue-1.0.0.tgz', content: packed },
      ...leaf('store').map((file) => ({ ...file, name: 'worker/charts/' + file.name })),
    ]),
  );
}

const defaults = {
  global: { region: 'root' },
  platform: {
    identity: 'platform',
    primary: {
      enabled: true,
      identity: 'primary',
      count: 0,
      global: { team: 'primary' },
      queue: { identity: 'primary-queue', count: 0 },
      store: { identity: 'primary-store', optional: null },
    },
    secondary: {
      enabled: false,
      identity: 'secondary',
      count: -1,
      queue: { identity: 'secondary-queue' },
      store: { identity: 'secondary-store' },
    },
  },
} satisfies ChartValues;

function definition(imported: ImportedChart, values: ChartValues = defaults) {
  const platform = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'platform', version: '1.0.0' },
    values: { identity: 'platform' },
    dependencies: [
      {
        chart: imported,
        alias: 'primary',
        conditions: ['primary.enabled'],
        importValues: ['defaults', { child: 'settings', parent: 'imported' }],
      },
      { chart: imported, alias: 'secondary', conditions: ['secondary.enabled'] },
    ],
  });
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    values,
    dependencies: [{ chart: platform }],
  });
}
async function put(root: string, path: string, content: string | Uint8Array) {
  const dest = join(root, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, content);
}
function rendered(output: string) {
  const items = new Map<string, unknown>();
  for (const doc of parseAllDocuments(output)) {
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
    assert.ok(!items.has(value.metadata.name), value.metadata.name);
    items.set(value.metadata.name, JSON.parse(value.data.values));
  }
  return items;
}
async function setup(t: TestContext) {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const helm: string = executable;
  const base = await mkdtemp(join(tmpdir(), 'timonel-imported-effective-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_NO_PLUGINS: '1',
    HELM_CACHE_HOME: join(base, 'helm-cache'),
    HELM_CONFIG_HOME: join(base, 'helm-config'),
    HELM_DATA_HOME: join(base, 'helm-data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: base, env, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const cache = join(base, 'cache');
  await mkdir(cache);
  async function acquire(content: Buffer, name: string) {
    await put(base, name, content);
    const imported = await importChart(
      { kind: 'local', path: name, digest: sha256(content) },
      { projectRoot: base, cacheRoot: cache, helmExecutable: helm },
    );
    await rm(join(base, name));
    return importChart({ kind: 'cached', lockDigest: imported.lock.digest }, { cacheRoot: cache });
  }
  const render = (path: string) =>
    rendered(run('template', 'fleet', path, '--dry-run=client', '--kube-version', '1.35.0'));
  return { base, helm, acquire, run, render };
}
async function materialize(path: string, files: readonly ChartFile[]) {
  for (const file of files)
    await put(path, file.path, 'content' in file ? file.content : file.read());
  // Test-only observation of the native platform values.
  await put(path, 'charts/platform/templates/probe.yaml', probe);
}
async function reference(path: string, original: Buffer, values: ChartValues) {
  await put(
    path,
    'Chart.yaml',
    'apiVersion: v2\nname: fleet\nversion: 1.0.0\ndependencies:\n- {name: platform, version: 1.0.0, repository: ""}\n',
  );
  await put(path, 'values.yaml', stringify(values));
  await put(
    path,
    'charts/platform/Chart.yaml',
    [
      'apiVersion: v2',
      'name: platform',
      'version: 1.0.0',
      'dependencies:',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: primary',
      '  condition: primary.enabled',
      '  import-values: [defaults, {child: settings, parent: imported}]',
      '- name: worker',
      '  version: 1.0.0',
      '  repository: ""',
      '  alias: secondary',
      '  condition: secondary.enabled',
      '',
    ].join('\n'),
  );
  await put(path, 'charts/platform/values.yaml', 'identity: platform\n');
  await put(path, 'charts/platform/charts/worker-1.0.0.tgz', original);
  await put(path, 'charts/platform/templates/probe.yaml', probe);
}
function blocked(error: unknown) {
  return error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED';
}
function schemaError(error: unknown) {
  return (
    error instanceof Error &&
    'status' in error &&
    error.status === 1 &&
    'stderr' in error &&
    typeof error.stderr === 'string' &&
    error.stderr.includes("values don't meet the specifications of the schema(s)")
  );
}

test('HC03/HC09 mixed effective values match original imported archives with nested packed and unpacked charts', async (t) => {
  const { base, helm, acquire, run, render } = await setup(t);
  const original = await archive();
  const imported = await acquire(original, 'worker-1.0.0.tgz');
  assert.equal(imported.lock.dependencies.length, 2);
  assert.deepEqual(
    new Set(imported.lock.dependencies.map((row) => row.format)),
    new Set(['archive', 'directory']),
  );
  const root = definition(imported);
  const options = {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    helmExecutable: helm,
  };
  const artifact = await buildArtifact(root, options);
  const repeated = await buildArtifact(root, options);
  assert.equal(repeated.manifestJson, artifact.manifestJson);
  const physical = artifact.files.filter((file): file is ImportedChartFile => !('content' in file));
  assert.equal(physical.length, 1);
  const external = physical[0];
  assert.ok(external);
  assert.deepEqual(Buffer.from(external.read()), original);
  assert.equal(external.lock.digest, imported.lock.digest);
  const projected = await projectImportedValues(physical);
  assert.equal(projected.filter((file) => file.path.endsWith('values.schema.json')).length, 3);
  assert.ok(projected.every((file) => !file.path.includes('/templates/')));
  const native = join(base, 'native', 'fleet');
  const oracle = join(base, 'oracle', 'fleet');
  await materialize(native, artifact.files);
  await reference(oracle, original, defaults);
  const actual = render(native);
  assert.deepEqual(actual, render(oracle));
  assert.deepEqual([...actual.keys()].sort(), [
    'platform',
    'primary',
    'primary-queue',
    'primary-store',
  ]);
  const platform = actual.get('platform');
  assert.ok(
    platform && typeof platform === 'object' && 'flag' in platform && 'imported' in platform,
  );
  assert.equal(platform.flag, true);
  assert.deepEqual(platform.imported, { retries: 2 });
  const queue = actual.get('primary-queue');
  assert.ok(queue && typeof queue === 'object' && 'count' in queue && 'global' in queue);
  assert.equal(queue.count, 0);
  assert.deepEqual(queue.global, { region: 'root', team: 'primary' });

  const both = {
    ...defaults,
    global: { region: 'override' },
    platform: {
      ...defaults.platform,
      secondary: { ...defaults.platform.secondary, enabled: true, count: 4 },
    },
  };
  const bothFiles = await compileChartFiles(definition(imported, both), undefined, undefined, helm);
  const bothPath = join(base, 'both', 'fleet');
  await materialize(bothPath, bothFiles);
  await reference(oracle, original, both);
  assert.deepEqual(render(bothPath), render(oracle));
  assert.equal(render(bothPath).size, 7);
  for (const [label, patch] of [
    ['direct imported refinement', { primary: { count: -1 } }],
    ['enabled previously disabled alias', { secondary: { enabled: true } }],
    ['nested packed refinement', { primary: { queue: { count: -1 } } }],
    ['nested unpacked refinement', { primary: { store: { count: -1 } } }],
    ['global inherited type', { primary: { global: { team: 42 } } }],
  ] as const) {
    // Explicit independent baked inputs matching the compiler's map overlay.
    const primary = 'primary' in patch ? patch.primary : undefined;
    const secondary = 'secondary' in patch ? patch.secondary : undefined;
    const invalid = {
      ...defaults,
      platform: {
        ...defaults.platform,
        primary: {
          ...defaults.platform.primary,
          ...primary,
          queue: {
            ...defaults.platform.primary.queue,
            ...(primary && 'queue' in primary ? primary.queue : {}),
          },
          store: {
            ...defaults.platform.primary.store,
            ...(primary && 'store' in primary ? primary.store : {}),
          },
          global: {
            ...defaults.platform.primary.global,
            ...(primary && 'global' in primary ? primary.global : {}),
          },
        },
        secondary: { ...defaults.platform.secondary, ...secondary },
      },
    };
    await assert.rejects(
      compileChartFiles(root, { platform: patch }, undefined, helm),
      blocked,
      label,
    );
    await reference(oracle, original, invalid);
    assert.throws(() => render(oracle), schemaError, label);
    t.diagnostic('Rejected by effective gate and original imported Helm schemas: ' + label);
  }
  // The effective gate never executes opaque templates; full Helm rendering does.
  const exploding = await compileChartFiles(
    root,
    { platform: { primary: { explode: true } } },
    undefined,
    helm,
  );
  const explodingPath = join(base, 'exploding', 'fleet');
  await materialize(explodingPath, exploding);
  assert.throws(() => render(explodingPath), /opaque template executed/);
  assert.deepEqual(await readFile(join(native, external.path)), original);
  assert.deepEqual(Buffer.from(imported.readArchive()), original);
  await mkdir(join(native, 'templates'), { recursive: true });
  assert.match(run('lint', native, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
});

test('effective mixed validation fails closed when a transitive packaged schema is missing', async (t) => {
  const { helm, acquire } = await setup(t);
  const imported = await acquire(await archive(false), 'worker-1.0.0.tgz');
  await assert.rejects(
    compileChartFiles(definition(imported), undefined, undefined, helm),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'CHART_IMPORTED_VALUES_BLOCKED',
  );
});

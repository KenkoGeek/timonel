import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments, stringify } from 'yaml';
import {
  ChartDefinition,
  ValueSchema,
  TimonelError,
  compileChartFiles,
  compileTemplateProgram,
  importChart,
  Template,
  valuesRef,
  type ChartFile,
} from 'timonel';
import { composeMixedChart, type NativeTemplateEmitter } from '../../dist/compiler/chart.js';
import { sha256 } from '../../dist/compiler/digest.js';

interface ProbeValues {
  enabled: boolean;
  count: number;
  label: string;
  workers: readonly { name: string; queues: readonly string[] }[];
}

const defaults = {
  enabled: true,
  count: 0,
  label: '00123',
  workers: [
    { name: 'api', queues: ['critical', 'normal'] },
    { name: 'batch', queues: [] },
  ],
} satisfies ProbeValues;

function resources(output: string): Map<string, object> {
  const result = new Map<string, object>();
  for (const doc of parseAllDocuments(output)) {
    assert.deepEqual(doc.errors, []);
    const value: unknown = doc.toJS();
    if (value === null) continue;
    assert.ok(typeof value === 'object' && 'kind' in value && value.kind === 'ConfigMap');
    assert.ok('metadata' in value && value.metadata && typeof value.metadata === 'object');
    assert.ok('name' in value.metadata && typeof value.metadata.name === 'string');
    assert.ok(!result.has(value.metadata.name));
    result.set(value.metadata.name, value);
  }
  return result;
}

test('Helm 4.3.2 renders and packages a three-level native and external tree', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-mixed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const external = join(dir, 'worker');
  const cacheRoot = join(dir, 'cache');
  await mkdir(join(external, 'templates'), { recursive: true });
  await mkdir(cacheRoot);
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'absent'),
    HELM_CACHE_HOME: join(dir, 'helm-cache'),
    HELM_CONFIG_HOME: join(dir, 'helm-config'),
    HELM_DATA_HOME: join(dir, 'helm-data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  await writeFile(
    join(external, 'Chart.yaml'),
    'apiVersion: v2\nname: worker\nversion: 1.2.3\nappVersion: "00123"\n',
  );
  await writeFile(join(external, 'values.yaml'), stringify(defaults));
  await writeFile(
    join(external, 'values.schema.json'),
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        count: { type: 'integer', minimum: 0 },
        label: { type: 'string' },
        global: { type: 'object', additionalProperties: { type: 'string' } },
        workers: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string' },
              queues: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    }),
  );
  await writeFile(
    join(external, 'templates/probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name | quote }}\ndata:\n' +
      '  appVersion: {{ .Chart.AppVersion | quote }}\n  count: {{ .Values.count | quote }}\n' +
      '  enabled: {{ .Values.enabled | quote }}\n  label: {{ .Values.label | quote }}\n' +
      '  workers: {{ .Values.workers | toJson | quote }}\n' +
      '  globals: {{ .Values.global | toJson | quote }}\n',
  );
  assert.match(run('lint', external, '--strict'), /0 chart\(s\) failed/);
  run('package', external, '--destination', dir);
  const archivePath = join(dir, 'worker-1.2.3.tgz');
  const original = await readFile(archivePath);
  const imported = await importChart(
    { kind: 'local', path: 'worker-1.2.3.tgz', digest: sha256(original) },
    { projectRoot: dir, cacheRoot, helmExecutable: helm },
  );
  const replay = await importChart(
    { kind: 'cached', lockDigest: imported.lock.digest },
    { cacheRoot },
  );
  await rm(archivePath);
  const platform = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'platform', version: '1.0.0' },
    values: {
      primary: { ...defaults, global: { team: 'child' } },
      secondary: { enabled: false },
      global: { team: 'platform' },
    },
    dependencies: [
      { chart: replay, alias: 'primary', conditions: ['primary.enabled'] },
      { chart: replay, alias: 'secondary', conditions: ['secondary.enabled'] },
    ],
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '4.0.0' },
    dependencies: [{ chart: platform }],
    valuesSchema: ValueSchema.read(
      Buffer.from(
        JSON.stringify({
          type: 'object',
          additionalProperties: false,
          properties: {
            platform: {
              type: 'object',
              additionalProperties: false,
              properties: {
                global: { type: 'object', additionalProperties: { type: 'string' } },
                primary: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    enabled: { type: 'boolean' },
                    global: { type: 'object', additionalProperties: { type: 'string' } },
                    count: { type: 'integer', minimum: 0 },
                    label: { type: 'string' },
                    workers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                          name: { type: 'string' },
                          queues: { type: 'array', items: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
                secondary: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    enabled: { type: 'boolean' },
                    global: { type: 'object', additionalProperties: { type: 'string' } },
                    count: { type: 'integer', minimum: 0 },
                    label: { type: 'string' },
                    workers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                          name: { type: 'string' },
                          queues: { type: 'array', items: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
            global: { type: 'object', additionalProperties: { type: 'string' } },
          },
        }),
      ),
    ),
  });
  const v = valuesRef<{ primary: ProbeValues }>().field('primary');
  const program = compileTemplateProgram([
    Template.emit(v.field('label')),
    Template.emit(v.field('count')),
    Template.when(v.field('enabled'), [
      Template.range(v.field('workers'), (worker) => [
        Template.emit(worker.field('name')),
        Template.range(worker.field('queues'), (queue) => [Template.emit(queue)]),
      ]),
    ]),
  ]);
  const emit: NativeTemplateEmitter = (definition) =>
    definition !== platform
      ? []
      : [
          // Fixed test observation wrapper; the program is generated from the typed IR.
          {
            path: 'templates/_probe.tpl',
            content:
              program.definitions + '{{ define "mixed.probe" }}' + program.body + '{{ end }}',
          },
          {
            path: 'templates/probe.yaml',
            content:
              'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: native-probe\ndata:\n  results: |\n{{ include "mixed.probe" . | indent 4 }}\n',
          },
        ];
  const compiled = await composeMixedChart(root, emit);
  const archive = compiled.find((file) => 'read' in file);
  assert.ok(archive && 'read' in archive);
  assert.equal(archive.path, 'charts/platform/charts/worker-1.2.3.tgz');
  assert.deepEqual(archive.read(), original);
  assert.equal(archive.digest, sha256(original));
  assert.equal(archive.lock.serialize(), imported.lock.serialize());
  const chartDir = join(dir, 'fleet');
  for (const file of compiled) {
    const target = join(chartDir, file.path);
    await mkdir(dirname(target), { recursive: true });
    if (file.path.endsWith('Chart.yaml'))
      await mkdir(join(dirname(target), 'templates'), { recursive: true });
    await writeFile(target, 'read' in file ? file.read() : file.content);
  }
  assert.deepEqual(await readFile(join(chartDir, archive.path)), original);
  assert.match(run('lint', chartDir, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  const rendered = resources(run('template', 'fixture', chartDir, '--dry-run=client'));
  assert.deepEqual([...rendered.keys()].sort(), ['native-probe', 'primary']);
  assert.deepEqual(rendered.get('primary'), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'primary' },
    data: {
      appVersion: '00123',
      count: '0',
      enabled: 'true',
      label: '00123',
      workers: JSON.stringify(defaults.workers),
      globals: JSON.stringify({ team: 'platform' }),
    },
  });
  assert.deepEqual(rendered.get('native-probe'), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'native-probe' },
    data: { results: '"00123"\n0\n"api"\n"critical"\n"normal"\n"batch"\n' },
  });
  const enabled = resources(
    run(
      'template',
      'fixture',
      chartDir,
      '--dry-run=client',
      '--set',
      'platform.secondary.enabled=true',
    ),
  );
  assert.deepEqual([...enabled.keys()].sort(), ['native-probe', 'primary', 'secondary']);
  run('package', chartDir, '--destination', dir);
  assert.deepEqual(
    resources(run('template', 'fixture', join(dir, 'fleet-4.0.0.tgz'), '--dry-run=client')),
    rendered,
  );
  const snapshot = (file: ChartFile) =>
    'read' in file
      ? {
          path: file.path,
          bytes: file.read(),
          manifest: file.readManifest(),
          digest: file.digest,
          lock: file.lock.serialize(),
          schema: file.schema,
        }
      : { path: file.path, bytes: Buffer.from(file.content, 'utf8') };
  const second = await compileChartFiles(root);
  assert.deepEqual(
    second.map(snapshot),
    compiled.filter((file) => !file.path.includes('/templates/')).map(snapshot),
  );

  // Repeat the complete compiler stage, including deferred native templates,
  // and materialize to a different directory. Compare actual bytes, not only
  // digests or render equivalence.
  const repeated = await composeMixedChart(root, emit);
  assert.deepEqual(repeated.map(snapshot), compiled.map(snapshot));
  const secondChartDir = join(dir, 'repeat', 'fleet');
  for (const file of repeated) {
    const target = join(secondChartDir, file.path);
    await mkdir(dirname(target), { recursive: true });
    if (file.path.endsWith('Chart.yaml'))
      await mkdir(join(dirname(target), 'templates'), { recursive: true });
    await writeFile(target, 'read' in file ? file.read() : file.content);
    assert.deepEqual(await readFile(target), await readFile(join(chartDir, file.path)));
  }
  assert.match(run('lint', secondChartDir, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  assert.deepEqual(
    resources(run('template', 'fixture', secondChartDir, '--dry-run=client')),
    rendered,
  );
  const secondDestination = join(dir, 'repeat');
  run('package', secondChartDir, '--destination', secondDestination);
  const secondPackage = join(secondDestination, 'fleet-4.0.0.tgz');
  assert.deepEqual(
    resources(run('template', 'fixture', secondPackage, '--dry-run=client')),
    rendered,
  );
  const overlay = {
    platform: {
      primary: { count: 7, label: 'release', workers: [{ name: 'new', queues: [] }] },
      secondary: { enabled: true },
    },
    global: { region: 'eu-west', team: 'ops' },
  };
  await assert.rejects(
    composeMixedChart(root, emit, { platform: { primary: { count: -1 } } }),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED',
  );
  const overlaid = await composeMixedChart(root, emit, overlay);
  const overlayDir = join(dir, 'overlay', 'fleet');
  for (const file of overlaid) {
    const target = join(overlayDir, file.path);
    await mkdir(dirname(target), { recursive: true });
    if (file.path.endsWith('Chart.yaml'))
      await mkdir(join(dirname(target), 'templates'), { recursive: true });
    await writeFile(target, 'read' in file ? file.read() : file.content);
    if (file.path !== 'values.yaml') {
      assert.deepEqual(await readFile(target), await readFile(join(chartDir, file.path)));
    }
  }
  assert.match(run('lint', overlayDir, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  const overlayFile = join(dir, 'reference-values.yaml');
  await writeFile(overlayFile, stringify(overlay));
  const expected = resources(
    run('template', 'fixture', chartDir, '--dry-run=client', '-f', overlayFile),
  );
  const actual = resources(run('template', 'fixture', overlayDir, '--dry-run=client'));
  assert.deepEqual(actual, expected);
  assert.deepEqual([...actual.keys()].sort(), ['native-probe', 'primary', 'secondary']);
  assert.deepEqual(actual.get('primary'), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'primary' },
    data: {
      appVersion: '00123',
      count: '7',
      enabled: 'true',
      label: 'release',
      workers: JSON.stringify(overlay.platform.primary.workers),
      globals: JSON.stringify({ region: 'eu-west', team: 'ops' }),
    },
  });
  run('package', overlayDir, '--destination', join(dir, 'overlay'));
  assert.deepEqual(
    resources(
      run('template', 'fixture', join(dir, 'overlay', 'fleet-4.0.0.tgz'), '--dry-run=client'),
    ),
    actual,
  );
  const firstPackageBytes = await readFile(join(dir, 'fleet-4.0.0.tgz'));
  const secondPackageBytes = await readFile(secondPackage);
  t.diagnostic('Composed artifacts compared byte-for-byte: ' + repeated.length);
  t.diagnostic(
    'Helm-repacked parent equality for this fixture: ' +
      String(firstPackageBytes.equals(secondPackageBytes)),
  );
  t.diagnostic(
    'Helm-repacked parent SHA-256: ' +
      sha256(firstPackageBytes) +
      ' / ' +
      sha256(secondPackageBytes),
  );
});

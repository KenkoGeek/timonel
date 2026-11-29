import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { ChartLock, ResolvedChartSource } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { composeNativeChart } from '../../dist/compiler/chart.js';
import { dependencyTree } from '../fixtures/native/dependency-tree.ts';

// Independent observation templates are test-only; Timonel does not accept raw templates.
const workerProbe = `apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Chart.Name | quote }}
data:
  global: {{ .Values.global | toJson | quote }}
  settings: {{ .Values.settings | toJson | quote }}
  helper: {{ include "fixture.region" . | quote }}
`;
const platformProbe = `apiVersion: v1
kind: ConfigMap
metadata:
  name: platform-probe
data:
  concurrency: {{ .Values.concurrency | toJson | quote }}
  imported: {{ .Values.workerSettings | toJson | quote }}
`;
const helperProbe = '{{- define "fixture.region" -}}{{ .Values.global.region }}{{- end -}}';

function parseResources(yaml: string): Map<string, Record<string, string>> {
  const resources = new Map<string, Record<string, string>>();
  for (const doc of parseAllDocuments(yaml)) {
    assert.deepEqual(doc.errors, []);
    const object: unknown = doc.toJS();
    if (object === null) continue;
    assert.ok(typeof object === 'object');
    assert.ok('kind' in object && object.kind === 'ConfigMap');
    assert.ok(
      'metadata' in object && object.metadata !== null && typeof object.metadata === 'object',
    );
    assert.ok('name' in object.metadata && typeof object.metadata.name === 'string');
    assert.ok('data' in object && object.data !== null && typeof object.data === 'object');
    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries(object.data)) {
      assert.equal(typeof value, 'string');
      data[key] = String(value);
    }
    assert.equal(resources.has(object.metadata.name), false);
    resources.set(object.metadata.name, data);
  }
  return resources;
}

test('real Helm 4.3.2 preserves native dependency semantics through three levels', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm), 'Set TIMONEL_TEST_HELM to the verified Helm 4.3.2 binary');
  const dir = await mkdtemp(join(tmpdir(), 'timonel-native-dependencies-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chart = join(dir, 'fleet');
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const run = (...args: string[]): string =>
    execFileSync(helm, args, { env, cwd: dir, encoding: 'utf8', timeout: 30_000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const root = dependencyTree();
  const files = composeNativeChart(root, (definition) => {
    switch (definition.metadata.name) {
      case 'worker':
        return [{ path: 'templates/probe.yaml', content: workerProbe }];
      case 'platform':
        return [{ path: 'templates/probe.yaml', content: platformProbe }];
      case 'helpers':
        return [{ path: 'templates/_probe.tpl', content: helperProbe }];
      default:
        return [];
    }
  });
  for (const file of files) {
    const destination = join(chart, file.path);
    await mkdir(dirname(destination), { recursive: true });
    // A chart directory can be empty of local templates (e.g. an umbrella).
    // Materialize its standard directory layout without introducing resources.
    if (file.path === 'Chart.yaml' || file.path.endsWith('/Chart.yaml')) {
      await mkdir(join(dirname(destination), 'templates'), { recursive: true });
    }
    await writeFile(destination, file.content);
  }
  const lint = run('lint', chart, '--strict', '--with-subcharts', '--kube-version', '1.35.0');
  assert.match(lint, /0 chart\(s\) failed/);
  const render = (...overrides: string[]) =>
    parseResources(
      run(
        'template',
        'fixture',
        chart,
        '--dry-run=client',
        '--kube-version',
        '1.35.0',
        ...overrides,
      ),
    );
  const defaults = render();
  assert.deepEqual([...defaults.keys()].sort(), ['platform-probe', 'primary']);
  const primary = defaults.get('primary');
  assert.ok(primary);
  assert.deepEqual(JSON.parse(primary.global ?? ''), { account: '00123', region: 'root-region' });
  assert.deepEqual(JSON.parse(primary.settings ?? ''), {
    enabled: false,
    queues: ['critical', 'normal'],
    retries: 0,
  });
  assert.equal(primary.helper, 'root-region');
  const platform = defaults.get('platform-probe');
  assert.ok(platform);
  assert.equal(platform.concurrency, '3');
  assert.deepEqual(JSON.parse(platform.imported ?? ''), {
    enabled: false,
    queues: ['critical', 'normal'],
    retries: 0,
  });
  const both = render(
    '--set',
    'tags.workers=true,platform.secondary.enabled=true,platform.concurrency=8',
  );
  assert.deepEqual([...both.keys()].sort(), ['platform-probe', 'primary', 'secondary', 'tagged']);
  assert.equal(both.get('platform-probe')?.concurrency, '8');
  assert.equal(both.get('secondary')?.helper, 'root-region');
  const tagged = render('--set', 'tags.optional=true');
  assert.deepEqual([...tagged.keys()].sort(), ['platform-probe', 'primary', 'tagged']);
  const firstConditionWins = render(
    '--set',
    'platform.fallback.enabled=true,platform.primary.enabled=false,platform.secondary.enabled=true',
  );
  assert.deepEqual([...firstConditionWins.keys()].sort(), ['platform-probe', 'secondary']);
  const archive = run('package', chart, '--destination', dir);
  assert.match(archive, /fleet-4\.0\.0\.tgz/);
  const packed = parseResources(
    run(
      'template',
      'fixture',
      join(dir, 'fleet-4.0.0.tgz'),
      '--dry-run=client',
      '--kube-version',
      '1.35.0',
    ),
  );
  assert.deepEqual(packed, defaults);
  const bytes = await readFile(join(dir, 'fleet-4.0.0.tgz'));
  const source = ResolvedChartSource.resolve({ kind: 'local', path: 'fleet-4.0.0.tgz' }, [
    { name: 'fleet', version: '4.0.0', digest: sha256(bytes) },
  ]);
  const lock = await ChartLock.create(source, bytes);
  assert.deepEqual(
    lock.dependencies.map((item) => item.path),
    [
      'platform',
      'platform/primary',
      'platform/primary/helpers',
      'platform/secondary',
      'platform/secondary/helpers',
      'platform/tagged',
      'platform/tagged/helpers',
    ],
  );
  assert.equal(
    lock.dependencies.find((item) => item.path === 'platform/primary')?.version,
    '2.1.0-rc.1+build.7',
  );
  await ChartLock.parse(lock.serialize()).verify(bytes);
});

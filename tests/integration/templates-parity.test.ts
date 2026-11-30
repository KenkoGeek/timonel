import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { nativeProgram } from '../fixtures/native/template-program.ts';
import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Component,
  Template,
  TemplateHelper,
  bindConfigMapHelper,
  conditionResource,
  compileChartFiles,
  literal,
  valuesRef,
} from 'timonel';

// Independent upstream templates are test-only reference inputs, not authoring APIs.
const referenceLibrary = [
  '{{ define "ref.upper" }}{{ mustToJson (upper .) }}{{ printf "\\n" }}{{ end }}',
  '{{ define "ref.report" }}',
  '{{ $name := .name }}',
  '{{ if .enabled }}{{ range $i,$worker := .workers }}',
  '{{ mustToJson $i }}{{ printf "\\n" }}{{ template "ref.upper" $worker.name }}',
  '{{ range $j,$job := $worker.jobs }}',
  '{{ mustToJson $j }}{{ printf "\\n" }}{{ mustToJson $job }}{{ printf "\\n" }}{{ mustToJson $name }}{{ printf "\\n" }}',
  '{{ else }}{{ mustToJson "no-jobs" }}{{ printf "\\n" }}{{ end }}',
  '{{ else }}{{ mustToJson "no-workers" }}{{ printf "\\n" }}{{ end }}',
  '{{ else }}{{ mustToJson "disabled" }}{{ printf "\\n" }}{{ end }}',
  '{{ range $key,$value := .labels }}{{ mustToJson $key }}{{ printf "\\n" }}{{ mustToJson $value }}{{ printf "\\n" }}',
  '{{ else }}{{ mustToJson "no-labels" }}{{ printf "\\n" }}{{ end }}',
  '{{ with .optional }}{{ mustToJson .text }}{{ printf "\\n" }}{{ mustToJson $name }}{{ printf "\\n" }}',
  '{{ else }}{{ mustToJson "no-scope" }}{{ printf "\\n" }}{{ end }}',
  '{{ block "ref.default" $name }}{{ mustToJson . }}{{ printf "\\n" }}{{ end }}',
  '{{ end }}',
  '{{ define "ref.root-report" }}{{ template "ref.report" . }}',
  '{{ block "ref.overridable" .name }}{{ mustToJson . }}{{ printf "\\n" }}{{ end }}{{ end }}',
].join('');
const referenceOverride = '{{ define "ref.overridable" }}{{ template "ref.upper" . }}{{ end }}';
function config(name: string, helper: string): string {
  return [
    'apiVersion: v1',
    'kind: ConfigMap',
    'metadata:',
    '  name: ' + name,
    'data:',
    '  report: {{ include "' + helper + '" .Values | quote }}',
    '  choice: {{ if .Values.enabled }}{{ .Values.detail | quote }}{{ else }}"fallback"{{ end }}',
    '',
  ].join('\n');
}
function resources(text: string): Map<string, unknown> {
  const result = new Map<string, unknown>();
  if (text.trim() === '') return result;
  for (const document of parseAllDocuments(text)) {
    assert.deepEqual(document.errors, []);
    const item: unknown = document.toJS();
    assert.ok(
      item &&
        typeof item === 'object' &&
        'metadata' in item &&
        item.metadata &&
        typeof item.metadata === 'object' &&
        'name' in item.metadata &&
        typeof item.metadata.name === 'string',
    );
    assert.ok('data' in item && item.data && typeof item.data === 'object');
    assert.ok(!result.has(item.metadata.name));
    result.set(item.metadata.name, item.data);
  }
  return result;
}
async function put(root: string, path: string, data: string) {
  const destination = join(root, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, data);
}

test('HC04-HC05 typed control flow, field branches, library helpers and explicit blocks match Helm', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-template-parity-'));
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
    execFileSync(helm, args, { cwd: base, env, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const fixture = nativeProgram();
  const paths = fixture.app.node.findAll().map((node) => node.node.path);
  const compiled = await compileChartFiles(fixture.root, undefined, fixture.components);
  assert.deepEqual(
    await compileChartFiles(fixture.root, undefined, [...fixture.components].reverse()),
    compiled,
  );
  assert.deepEqual(
    fixture.app.node.findAll().map((node) => node.node.path),
    paths,
  );
  const actual = join(base, 'native', 'fleet');
  const reference = join(base, 'reference', 'fleet');
  for (const file of compiled) {
    assert.ok('content' in file);
    await put(actual, file.path, file.content);
  }
  assert.ok(compiled.some((file) => file.path === 'charts/shared/templates/_timonel-helpers.tpl'));
  assert.ok(
    compiled.some(
      (file) => file.path === 'charts/worker/charts/shared/templates/_timonel-helpers.tpl',
    ),
  );
  assert.ok(!compiled.some((file) => file.path === 'charts/shared/templates/resources.yaml'));
  // Independent metadata and values (not copied from compiled chart output).
  await put(
    reference,
    'Chart.yaml',
    'apiVersion: v2\nname: fleet\nversion: 1.0.0\ndependencies:\n- {name: shared, version: 1.0.0, repository: ""}\n- {name: worker, version: 1.0.0, repository: ""}\n',
  );
  await put(
    reference,
    'values.yaml',
    [
      'enabled: true',
      'name: Root',
      'detail: |-',
      '  {{ fail "literal data" }}',
      '  second line',
      'workers: [{name: alpha, jobs: [first, second]}, {name: beta, jobs: []}]',
      'labels: {z: last, a: first}',
      'optional: {text: scope}',
      'worker: {}',
      '',
    ].join('\n'),
  );
  await put(
    reference,
    'charts/worker/Chart.yaml',
    'apiVersion: v2\nname: worker\nversion: 1.0.0\ndependencies:\n- {name: shared, version: 1.0.0, repository: ""}\n',
  );
  await put(
    reference,
    'charts/worker/values.yaml',
    'enabled: false\nname: Child\ndetail: child detail\nworkers: []\nlabels: {}\n',
  );
  for (const path of ['charts/shared', 'charts/worker/charts/shared']) {
    await put(
      reference,
      path + '/Chart.yaml',
      'apiVersion: v2\nname: shared\nversion: 1.0.0\ntype: library\n',
    );
    await put(reference, path + '/templates/_reference.tpl', referenceLibrary);
  }
  await put(reference, 'templates/_override.tpl', referenceOverride);
  await put(reference, 'templates/root.yaml', config('root-config', 'ref.root-report'));
  await put(
    reference,
    'charts/worker/templates/config.yaml',
    config('worker-config', 'ref.report'),
  );
  await put(
    reference,
    'templates/branch.yaml',
    [
      '{{ if .Values.enabled }}',
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata: {name: optional}',
      'data: {message: enabled}',
      '{{ else }}',
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata: {name: alternate}',
      'data: {message: disabled}',
      '{{ end }}',
      '',
    ].join('\n'),
  );
  for (const chart of [actual, reference])
    assert.match(run('lint', chart, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  const render = (chart: string, ...args: string[]) =>
    resources(
      run('template', 'fleet', chart, '--dry-run=client', '--kube-version', '1.35.0', ...args),
    );
  const baseline = render(actual);
  assert.deepEqual(baseline, render(reference));
  assert.equal(baseline.size, 3);
  assert.ok(baseline.has('optional') && !baseline.has('alternate'));
  assert.deepEqual(baseline.get('root-config'), {
    choice: '{{ fail "literal data" }}\nsecond line',
    report:
      [
        0,
        'ALPHA',
        0,
        'first',
        'Root',
        1,
        'second',
        'Root',
        1,
        'BETA',
        'no-jobs',
        'a',
        'first',
        'z',
        'last',
        'scope',
        'Root',
        'Root',
        'ROOT',
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
  });
  assert.deepEqual(baseline.get('worker-config'), {
    choice: 'fallback',
    report:
      ['disabled', 'no-labels', 'no-scope', 'Child'].map((x) => JSON.stringify(x)).join('\n') +
      '\n',
  });
  const values = join(base, 'overlay.json');
  for (const overlay of [
    {
      enabled: false,
      workers: [],
      labels: null,
      optional: null,
      worker: { enabled: true, workers: [{ name: 'child', jobs: ['work'] }] },
    },
    {
      enabled: true,
      workers: [],
      optional: { text: '' },
      name: '',
      detail: '',
      worker: { enabled: false },
    },
    { enabled: false, detail: 123 },
  ]) {
    await writeFile(values, JSON.stringify(overlay));
    const output = render(actual, '-f', values);
    assert.deepEqual(output, render(reference, '-f', values));
    assert.equal(output.size, 3);
    assert.equal(output.has('optional'), overlay.enabled);
    assert.equal(output.has('alternate'), !overlay.enabled);
  }
  await writeFile(values, JSON.stringify({ enabled: 'false' }));
  assert.throws(() => render(actual, '-f', values), /expected boolean condition/);
  await writeFile(values, JSON.stringify({ enabled: true, detail: 42 }));
  assert.throws(() => render(actual, '-f', values), /expected string field/);
  for (const invalid of [
    { workers: { alpha: { name: 'wrong-kind', jobs: [] } } },
    { workers: 3 },
    { workers: [{ name: 'alpha', jobs: { first: 'wrong-kind' } }] },
  ]) {
    await writeFile(values, JSON.stringify(invalid));
    assert.throws(() => render(actual, '-f', values), /expected array collection/);
  }
  for (const invalid of [{ labels: ['wrong-kind'] }, { labels: 'wrong-kind' }]) {
    await writeFile(values, JSON.stringify(invalid));
    assert.throws(() => render(actual, '-f', values), /expected map collection/);
  }
  // Null and empty collections intentionally retain Helm's range-else behavior.
  await writeFile(values, JSON.stringify({ workers: null, labels: null, optional: null }));
  assert.deepEqual(render(actual, '-f', values), render(reference, '-f', values));

  assert.match(run('package', actual, '--destination', base), /fleet-1\.0\.0\.tgz/);
  assert.deepEqual(render(join(base, 'fleet-1.0.0.tgz')), baseline);
});

test('omitted resources do not leave empty YAML documents and disabled libraries do not silently fall back', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-conditional-library-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'absent'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
    HELM_NO_PLUGINS: '1',
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const helper = new TemplateHelper<string>('fleet.conditional-helper', (arg) => [
    Template.emit(arg),
  ]);
  const library = new ChartDefinition({
    kind: 'library',
    metadata: { name: 'shared', version: '1.0.0' },
    helpers: [helper.definition()],
  });
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: library, conditions: ['shared.enabled'] }],
    values: { enabled: false, shared: { enabled: true } },
  });
  const tree = new Chart(new App(), 'root');
  const config = new KubeConfigMap(tree, 'probe', {
    metadata: { name: 'probe' },
    data: { message: 'placeholder' },
  });
  conditionResource(config, valuesRef<{ enabled: boolean }>().field('enabled'));
  bindConfigMapHelper(config, 'message', helper, literal('data'));
  const chartPath = join(dir, 'fleet');
  for (const file of await compileChartFiles(root, undefined, [
    new Component({ id: 'root', chart: root, resources: tree }),
  ])) {
    assert.ok('content' in file);
    await put(chartPath, file.path, file.content);
  }
  assert.match(run('lint', chartPath, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
  const render = (...extra: string[]) =>
    run('template', 'fleet', chartPath, '--dry-run=client', ...extra);
  assert.equal(render().trim(), '');
  assert.equal(render('--set', 'shared.enabled=false').trim(), '');
  assert.deepEqual(
    resources(render('--set', 'enabled=true')),
    new Map([['probe', { message: '"data"\n' }]]),
  );
  assert.throws(
    () => render('--set', 'enabled=true', '--set', 'shared.enabled=false'),
    /no template.*associated with template/,
  );
});

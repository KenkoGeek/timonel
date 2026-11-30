import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import {
  ChartDefinition,
  compileChartDefinitions,
  compileTemplateProgram,
  HelmContext as c,
  HelmMaps as m,
  helmList,
  literal as l,
  Template,
  valuesRef,
} from 'timonel';
import type { FunctionCase } from '../fixtures/native/function-case.ts';

function contextCases(): readonly FunctionCase[] {
  return [
    { name: 'release name', expression: c.release.name, reference: '.Release.Name' },
    { name: 'release namespace', expression: c.release.namespace, reference: '.Release.Namespace' },
    { name: 'install', expression: c.release.isInstall, reference: '.Release.IsInstall' },
    { name: 'upgrade', expression: c.release.isUpgrade, reference: '.Release.IsUpgrade' },
    { name: 'revision', expression: c.release.revision, reference: '.Release.Revision' },
    { name: 'service', expression: c.release.service, reference: '.Release.Service' },
    { name: 'chart name', expression: c.chart.name, reference: '.Chart.Name' },
    { name: 'chart version', expression: c.chart.version, reference: '.Chart.Version' },
    { name: 'app version', expression: c.chart.appVersion, reference: '.Chart.AppVersion' },
    { name: 'API version', expression: c.chart.apiVersion, reference: '.Chart.APIVersion' },
    { name: 'type', expression: c.chart.type, reference: '.Chart.Type' },
    { name: 'root', expression: c.chart.isRoot, reference: '.Chart.IsRoot' },
    { name: 'description', expression: c.chart.description, reference: '.Chart.Description' },
    { name: 'home', expression: c.chart.home, reference: '.Chart.Home' },
    { name: 'icon', expression: c.chart.icon, reference: '.Chart.Icon' },
    {
      name: 'kube version constraint',
      expression: c.chart.kubeVersion,
      reference: '.Chart.KubeVersion',
    },
    { name: 'deprecated', expression: c.chart.deprecated, reference: '.Chart.Deprecated' },
    { name: 'condition', expression: c.chart.condition, reference: '.Chart.Condition' },
    { name: 'tags', expression: c.chart.tags, reference: '.Chart.Tags' },
    { name: 'sources', expression: c.chart.sources, reference: '.Chart.Sources' },
    { name: 'keywords', expression: c.chart.keywords, reference: '.Chart.Keywords' },
    { name: 'annotations', expression: c.chart.annotations, reference: '.Chart.Annotations' },
    { name: 'maintainers', expression: c.chart.maintainers, reference: '.Chart.Maintainers' },
    { name: 'dependencies', expression: c.chart.dependencies, reference: '.Chart.Dependencies' },
    {
      name: 'kube version',
      expression: c.capabilities.kubeVersion.version,
      reference: '.Capabilities.KubeVersion.Version',
    },
    {
      name: 'kube major',
      expression: c.capabilities.kubeVersion.major,
      reference: '.Capabilities.KubeVersion.Major',
    },
    {
      name: 'kube minor',
      expression: c.capabilities.kubeVersion.minor,
      reference: '.Capabilities.KubeVersion.Minor',
    },
    {
      name: 'kube git version',
      expression: c.capabilities.kubeVersion.gitVersion,
      reference: '.Capabilities.KubeVersion.GitVersion',
    },
    {
      name: 'kube normalized version',
      expression: c.capabilities.kubeVersion.string,
      reference: '.Capabilities.KubeVersion.String',
    },
    {
      name: 'Helm version',
      expression: c.capabilities.helmVersion.version,
      reference: '.Capabilities.HelmVersion.Version',
    },
    {
      name: 'Helm commit',
      expression: c.capabilities.helmVersion.gitCommit,
      reference: '.Capabilities.HelmVersion.GitCommit',
    },
    {
      name: 'Helm tree',
      expression: c.capabilities.helmVersion.gitTreeState,
      reference: '.Capabilities.HelmVersion.GitTreeState',
    },
    {
      name: 'Helm Go',
      expression: c.capabilities.helmVersion.goVersion,
      reference: '.Capabilities.HelmVersion.GoVersion',
    },
    {
      name: 'Helm kube client',
      expression: c.capabilities.helmVersion.kubeClientVersion,
      reference: '.Capabilities.HelmVersion.KubeClientVersion',
    },
    {
      name: 'API versions',
      expression: c.capabilities.apiVersions.pipe('sortAlpha'),
      reference: 'sortAlpha .Capabilities.APIVersions',
    },
    {
      name: 'API discovery',
      expression: c.capabilities.hasApi('fixture.invalid/v1/Widget'),
      reference: '.Capabilities.APIVersions.Has "fixture.invalid/v1/Widget"',
    },
    { name: 'template name', expression: c.template.name, reference: '.Template.Name' },
    { name: 'template base', expression: c.template.basePath, reference: '.Template.BasePath' },
    {
      name: 'subchart presence',
      expression: c.hasSubchart('primary'),
      reference: 'hasKey .Subcharts "primary"',
    },
    {
      name: 'file text',
      expression: c.files.get('assets/config/a.txt'),
      reference: '.Files.Get "assets/config/a.txt"',
    },
    {
      name: 'file bytes',
      expression: c.files.getBytes('assets/config/a.txt'),
      reference: '.Files.GetBytes "assets/config/a.txt"',
    },
    {
      name: 'file lines',
      expression: c.files.lines('assets/config/a.txt'),
      reference: '.Files.Lines "assets/config/a.txt"',
    },
    {
      name: 'missing file',
      expression: c.files.get('assets/missing.txt'),
      reference: '.Files.Get "assets/missing.txt"',
    },
    {
      name: 'ignored file',
      expression: c.files.get('assets/config/drop.txt'),
      reference: '.Files.Get "assets/config/drop.txt"',
    },
    { name: 'glob', expression: c.files.glob('assets/**'), reference: '.Files.Glob "assets/**"' },
    {
      name: 'as config',
      expression: c.files.asConfig('assets/config/*'),
      reference: '(.Files.Glob "assets/config/*").AsConfig',
    },
    {
      name: 'as secrets',
      expression: c.files.asSecrets('assets/config/*'),
      reference: '(.Files.Glob "assets/config/*").AsSecrets',
    },
  ];
}
function mapCases(): readonly FunctionCase[] {
  const v = valuesRef<{
    left: { nested: { a: number }; enabled: boolean; count: number };
    right: { nested: { b: number }; enabled: boolean; count: number };
  }>();
  const left = v.field('left'),
    right = v.field('right');
  return [
    {
      name: 'dict',
      expression: m.dict({ zero: l(0), no: l(false), nil: l(null) }),
      reference: 'dict "zero" 0 "no" false "nil" (index (dict) "nil")',
    },
    { name: 'list', expression: helmList(l('x'), l(2), l(false)), reference: 'list "x" 2 false' },
    {
      name: 'merge',
      expression: m.merge(left, right),
      reference: 'mustMerge (mustDeepCopy .Values.left) (mustDeepCopy .Values.right)',
    },
    {
      name: 'overwrite',
      expression: m.mergeOverwrite(left, right),
      reference: 'mustMergeOverwrite (mustDeepCopy .Values.left) (mustDeepCopy .Values.right)',
    },
    {
      name: 'set',
      expression: m.set(left, 'new', l('text')),
      reference: 'set (mustDeepCopy .Values.left) "new" "text"',
    },
    {
      name: 'set null',
      expression: m.set(left, 'nil', l(null)),
      reference: 'set (mustDeepCopy .Values.left) "nil" (index (dict) "nil")',
    },
    {
      name: 'unset',
      expression: m.unset(right, 'count'),
      reference: 'unset (mustDeepCopy .Values.right) "count"',
    },
    {
      name: 'keys',
      expression: m.keys(left, right),
      reference: 'keys .Values.left .Values.right | uniq | sortAlpha',
    },
    {
      name: 'pick',
      expression: m.pick(left, 'nested', 'count'),
      reference: 'pick .Values.left "nested" "count"',
    },
    {
      name: 'omit',
      expression: m.omit(right, 'enabled'),
      reference: 'omit .Values.right "enabled"',
    },
    {
      name: 'pluck',
      expression: m.pluck('count', left, right),
      reference: 'pluck "count" .Values.left .Values.right',
    },
    {
      name: 'dig',
      expression: m.dig(m.dict({ nested: m.dict({ a: l(2) }) }), l(-1), 'nested', 'a'),
      reference: 'dig "nested" "a" -1 (dict "nested" (dict "a" 2))',
    },
    {
      name: 'dig missing',
      expression: m.dig(m.dict({ nested: m.dict({ a: l(2) }) }), l(-1), 'nested', 'missing'),
      reference: 'dig "nested" "missing" -1 (dict "nested" (dict "a" 2))',
    },
    { name: 'original left', expression: left, reference: '.Values.left' },
    { name: 'original right', expression: right, reference: '.Values.right' },
  ];
}
async function put(root: string, path: string, content: string) {
  const dest = join(root, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, content);
}
test('HC07 contexts and HC06 isolated map composition match Helm in two render profiles and packaged output', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const helm: string = executable;
  const base = await mkdtemp(join(tmpdir(), 'timonel-context-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_NO_PLUGINS: '1',
    TZ: 'UTC',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, {
      cwd: base,
      env,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const child = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: { enabled: true, message: 'child' },
    packaging: { assets: [{ path: 'config/a.txt', content: 'child\n' }] },
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: {
      name: 'fleet',
      version: '1.0.0',
      appVersion: '2.0',
      description: 'fixture',
      maintainers: [{ name: 'owner' }],
    },
    values: {
      primary: { enabled: true },
      left: { nested: { a: 1 }, enabled: false, count: 0 },
      right: { nested: { b: 2 }, enabled: true, count: 5 },
    },
    dependencies: [{ chart: child, alias: 'primary', conditions: ['primary.enabled'] }],
    packaging: {
      assets: [
        { path: 'config/a.txt', content: 'first\nsecond\n' },
        { path: 'config/b.txt', content: '{{ fail "inert" }}' },
        { path: 'config/drop.txt', content: 'ignored' },
      ],
      ignoreAssets: ['config/drop.txt'],
    },
  });
  const cases = [...contextCases(), ...mapCases()];
  const native = join(base, 'native', 'fleet'),
    reference = join(base, 'reference', 'fleet');
  const wrapper = (name: string) =>
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ' +
    name +
    '\ndata:\n  results: |\n{{ include "' +
    name +
    '" . | indent 4 }}\n';
  for (const [path, typed] of [
    [native, true],
    [reference, false],
  ] as const) {
    for (const file of compileChartDefinitions(root)) await put(path, file.path, file.content);
    const body = typed
      ? compileTemplateProgram(cases.map((row) => Template.emit(row.expression))).body
      : cases.map((row) => '{{ ' + row.reference + ' | mustToJson }}\n').join('');
    const guarded = typed
      ? compileTemplateProgram([
          Template.when(
            c.hasSubchart('primary'),
            [Template.emit(c.subchartValues<{ message: string }>('primary').field('message'))],
            [Template.emit(l('disabled'))],
          ),
        ]).body
      : '{{ if hasKey .Subcharts "primary" }}{{ mustToJson .Subcharts.primary.Values.message }}{{ else }}{{ mustToJson "disabled" }}{{ end }}\n';
    await put(
      path,
      'templates/_probe.tpl',
      '{{ define "root-probe" }}' + body + guarded + '{{ end }}',
    );
    await put(path, 'templates/probe.yaml', wrapper('root-probe'));
    const childBody = typed
      ? compileTemplateProgram([
          Template.emit(c.chart.name),
          Template.emit(c.chart.isRoot),
          Template.emit(c.files.get('assets/config/a.txt')),
        ]).body
      : '{{ mustToJson .Chart.Name }}\n{{ mustToJson .Chart.IsRoot }}\n{{ mustToJson (.Files.Get "assets/config/a.txt") }}\n';
    await put(
      path,
      'charts/worker/templates/_child.tpl',
      '{{ define "child-probe" }}' + childBody + '{{ end }}',
    );
    await put(path, 'charts/worker/templates/probe.yaml', wrapper('child-probe'));
  }
  function render(path: string, ...extra: string[]) {
    const out = run('template', 'voyage', path, '--dry-run=client', ...extra);
    const result = new Map<string, unknown[]>();
    for (const doc of parseAllDocuments(out)) {
      assert.deepEqual(doc.errors, []);
      const obj: unknown = doc.toJS();
      assert.ok(
        obj &&
          typeof obj === 'object' &&
          'metadata' in obj &&
          obj.metadata &&
          typeof obj.metadata === 'object' &&
          'name' in obj.metadata &&
          typeof obj.metadata.name === 'string' &&
          'data' in obj &&
          obj.data &&
          typeof obj.data === 'object' &&
          'results' in obj.data &&
          typeof obj.data.results === 'string',
      );
      result.set(
        obj.metadata.name,
        obj.data.results
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      );
    }
    return result;
  }
  const profiles = [
    ['--namespace', 'alpha', '--kube-version', '1.35.0'],
    [
      '--namespace',
      'beta',
      '--kube-version',
      '1.37.0',
      '--is-upgrade',
      '--api-versions',
      'fixture.invalid/v1/Widget',
      '--set',
      'primary.enabled=false',
    ],
  ];
  for (const profile of profiles) {
    const actual = render(native, ...profile),
      expected = render(reference, ...profile);
    const rows = actual.get('root-probe'),
      oracle = expected.get('root-probe');
    assert.ok(rows && oracle);
    assert.equal(rows.length, cases.length + 1);
    for (const [i, row] of cases.entries()) assert.deepEqual(rows[i], oracle[i], row.name);
    assert.deepEqual(actual, expected);
    assert.deepEqual(render(native, ...profile), actual);
    assert.deepEqual(rows[cases.findIndex((row) => row.name === 'original left')], {
      nested: { a: 1 },
      enabled: false,
      count: 0,
    });
    assert.deepEqual(rows[cases.findIndex((row) => row.name === 'original right')], {
      nested: { b: 2 },
      enabled: true,
      count: 5,
    });
  }
  assert.deepEqual(render(native, ...profiles[0]!).get('child-probe'), [
    'primary',
    false,
    'child\n',
  ]);
  assert.equal(render(native, ...profiles[1]!).has('child-probe'), false);
  await mkdir(join(base, 'packed'));
  run('package', native, '--destination', join(base, 'packed'));
  const packed = join(base, 'packed/fleet-1.0.0.tgz');
  assert.ok((await readFile(packed)).length > 0);
  assert.deepEqual(render(packed, ...profiles[0]!), render(native, ...profiles[0]!));
  assert.match(
    run('lint', native, '--strict', '--with-subcharts', '--kube-version', '1.35.0'),
    /0 chart\(s\) failed/,
  );
  t.diagnostic(
    'Compared ' +
      cases.length +
      ' context/map results in two release profiles, conditional child context, and packed chart replay.',
  );
});

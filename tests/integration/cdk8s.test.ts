import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { ChartDefinition, Component, compileChartFiles, defineCustomResource } from 'timonel';
import { Widget, widgetOptions } from '../fixtures/native/custom-widget.ts';
import { cdk8sFixture } from '../fixtures/native/cdk8s-chart.ts';

function identity(value: unknown): string {
  assert.ok(value && typeof value === 'object' && 'kind' in value && 'metadata' in value);
  assert.ok(value.metadata && typeof value.metadata === 'object' && 'name' in value.metadata);
  return String(value.kind) + '/' + String(value.metadata.name);
}

test('Helm renders native cdk8s constructs without changing resource semantics', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-cdk8s-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chart = join(dir, 'fleet');
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { env, cwd: dir, encoding: 'utf8', timeout: 30_000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const fixture = cdk8sFixture();
  const createWidget = defineCustomResource(Widget, widgetOptions);
  const widget = createWidget(fixture.chart, 'widget', {
    replicas: 0,
    message: '{{ fail "literal CRD data" }}' + String.fromCharCode(10) + 'second line',
  });
  widget.node.addDependency(fixture.config);
  const expected: unknown[] = fixture.chart.toJson();
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
  });
  const components = [new Component({ id: 'fleet', chart: definition, resources: fixture.chart })];
  const files = await compileChartFiles(definition, undefined, components);
  assert.deepEqual(await compileChartFiles(definition, undefined, components), files);
  for (const file of files) {
    assert.ok('content' in file);
    const path = join(chart, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.content);
  }
  assert.match(run('lint', chart, '--strict', '--kube-version', '1.35.0'), /0 chart\(s\) failed/);
  const render = (path: string) => {
    const rendered = run('template', 'fleet', path, '--dry-run=client', '--kube-version', '1.35.0');
    const actual: unknown[] = [];
    for (const doc of parseAllDocuments(rendered)) {
      assert.deepEqual(doc.errors, []);
      const value: unknown = doc.toJS();
      if (value !== null) actual.push(value);
    }
    return actual
      .map((value) => [identity(value), value] as const)
      .sort(([a], [b]) => a.localeCompare(b));
  };
  const want = expected
    .map((value) => [identity(value), value] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  assert.equal(want.length, 5);
  assert.deepEqual(render(chart), want);
  assert.match(run('package', chart, '--destination', dir), /fleet-1\.0\.0\.tgz/);
  assert.deepEqual(render(join(dir, 'fleet-1.0.0.tgz')), want);
});

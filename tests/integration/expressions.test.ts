import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { ChartDefinition, compileChartDefinitions, compileTemplateProgram } from 'timonel';
import { expressionTree, type FixtureValues } from '../fixtures/native/expression-tree.ts';

test('Helm renders the same typed AST under multiple value contexts', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-expressions-'));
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
  const values = {
    enabled: true,
    name: 'FLEET',
    count: 3,
    zero: 0,
    disabled: false,
    empty: '',
    nil: null,
    multiline: 'first\nsecond\n',
    'odd.key': 'preserved',
    workers: [
      { name: 'api', queues: ['urgent', 'normal'] },
      { name: 'batch', queues: [] },
    ],
    labels: { z: 'last', a: 'first' },
    optional: { label: 'scoped' },
  } satisfies FixtureValues;
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fleet', version: '1.0.0' },
    values,
  });
  for (const file of compileChartDefinitions(definition)) {
    const destination = join(chart, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.content);
  }
  await mkdir(join(chart, 'templates'), { recursive: true });
  const program = compileTemplateProgram(expressionTree());
  // Fixed observation wrapper, not a native raw-template API. Indent the output
  // after evaluation so control actions do not alter the block scalar structure.
  const wrapper =
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: expression-probe\ndata:\n  results: |\n' +
    '{{ include "fixture.probe" . | indent 4 }}\n';
  await writeFile(
    join(chart, 'templates/_probe.tpl'),
    program.definitions + '{{ define "fixture.probe" }}' + program.body + '{{ end }}',
  );
  await writeFile(join(chart, 'templates/probe.yaml'), wrapper);
  assert.match(run('lint', chart, '--strict', '--kube-version', '1.35.0'), /0 chart\(s\) failed/);
  const render = (...extra: string[]): unknown[] => {
    const rendered = run(
      'template',
      'fixture',
      chart,
      '--dry-run=client',
      '--kube-version',
      '1.35.0',
      ...extra,
    );
    const docs = parseAllDocuments(rendered);
    assert.equal(docs.length, 1);
    const doc = docs[0];
    assert.ok(doc);
    assert.deepEqual(doc.errors, []);
    const value: unknown = doc.toJS();
    assert.ok(value && typeof value === 'object' && 'data' in value);
    assert.ok(value.data && typeof value.data === 'object' && 'results' in value.data);
    assert.equal(typeof value.data.results, 'string');
    return String(value.data.results)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  };
  const common = [
    'FLEET',
    3,
    0,
    false,
    '',
    null,
    'first\nsecond\n',
    'preserved',
    'literal {{ fail "injected" }}\n"\\😀',
    null,
    'fleet',
    true,
  ];
  assert.deepEqual(render(), [
    ...common,
    0,
    'API',
    0,
    'urgent',
    'api',
    'FLEET',
    1,
    'normal',
    'api',
    'FLEET',
    1,
    'BATCH',
    'empty-queues',
    'a',
    'first',
    'z',
    'last',
    'scoped',
    'FLEET',
    true,
    true,
    true,
    'FLEET',
    'REPEAT',
    null,
  ]);
  const overlay = join(dir, 'overlay.json');
  await writeFile(overlay, JSON.stringify({ enabled: false, labels: null, optional: null }));
  assert.deepEqual(render('-f', overlay), [
    ...common,
    'disabled-branch',
    'empty-labels',
    'empty-optional',
    false,
    false,
    true,
    'FLEET',
    'REPEAT',
    null,
  ]);
  const empty = join(dir, 'empty.json');
  await writeFile(empty, JSON.stringify({ workers: [], optional: {} }));
  assert.deepEqual(render('-f', empty), [
    ...common,
    'empty-workers',
    'a',
    'first',
    'z',
    'last',
    'scoped',
    'FLEET',
    true,
    true,
    true,
    'FLEET',
    'REPEAT',
    null,
  ]);
});

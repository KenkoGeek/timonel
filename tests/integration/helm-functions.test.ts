import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { parseAllDocuments } from 'yaml';
import {
  ChartDefinition,
  compileChartDefinitions,
  compileTemplateProgram,
  Template,
  helmFunction as f,
  helmRequired,
  literal as l,
  valuesRef,
  helmList,
} from 'timonel';
import { functionCases1 } from '../fixtures/native/functions-1.ts';
import { functionCases2 } from '../fixtures/native/functions-2.ts';
import { functionCases3 } from '../fixtures/native/functions-3.ts';
import { functionCases4 } from '../fixtures/native/functions-4.ts';

async function setup(t: TestContext) {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const helm: string = executable;
  const base = await mkdtemp(join(tmpdir(), 'timonel-functions-'));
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
  async function put(root: string, path: string, content: string) {
    const dest = join(root, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'fixture', version: '1.0.0' },
  });
  const wrapper =
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: function-probe\ndata:\n  results: |\n{{ include "fixture.probe" . | indent 4 }}\n';
  async function chart(name: string, body: string, definitions = '') {
    const path = join(base, name);
    for (const file of compileChartDefinitions(root)) await put(path, file.path, file.content);
    await put(
      path,
      'templates/_probe.tpl',
      definitions + '{{ define "fixture.probe" }}' + body + '{{ end }}',
    );
    await put(path, 'templates/probe.yaml', wrapper);
    return path;
  }
  function render(path: string, ...extra: string[]): unknown[] {
    const output = run(
      'template',
      'fixture',
      path,
      '--dry-run=client',
      '--kube-version',
      '1.35.0',
      ...extra,
    );
    const docs = parseAllDocuments(output);
    assert.equal(docs.length, 1);
    assert.deepEqual(docs[0]?.errors, []);
    const value: unknown = docs[0]?.toJS();
    assert.ok(
      value &&
        typeof value === 'object' &&
        'data' in value &&
        value.data &&
        typeof value.data === 'object' &&
        'results' in value.data,
    );
    assert.equal(typeof value.data.results, 'string');
    return String(value.data.results)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  }
  return { chart, render, run };
}

test('213 declared function and pipeline cases match independent Go expressions in real Helm', async (t) => {
  const { chart, render, run } = await setup(t);
  const groups = [functionCases1(), functionCases2(), functionCases3(), functionCases4()];
  assert.equal(groups.flat().length, 213);
  for (const [index, cases] of groups.entries()) {
    await t.test('function group ' + (index + 1) + ' (' + cases.length + ' cases)', async () => {
      const program = compileTemplateProgram(cases.map((item) => Template.emit(item.expression)));
      const actual = await chart('typed-' + index, program.body, program.definitions);
      const expected = await chart(
        'reference-' + index,
        cases.map((item) => '{{ ' + item.reference + ' | mustToJson }}\n').join(''),
      );
      const results = render(actual);
      const reference = render(expected);
      assert.equal(results.length, cases.length);
      assert.equal(reference.length, cases.length);
      for (const [i, item] of cases.entries())
        assert.deepEqual(results[i], reference[i], item.name);
      assert.deepEqual(render(actual), results);
      assert.match(
        run('lint', actual, '--strict', '--kube-version', '1.35.0'),
        /0 chart\(s\) failed/,
      );
      t.diagnostic(
        'Passed ' + cases.length + ' cases: ' + cases.map((item) => item.name).join(', '),
      );
    });
  }
});

test('required, fail and error-returning profiles match upstream failure behavior', async (t) => {
  const { chart, render } = await setup(t);
  const cases = [
    {
      name: 'required',
      expression: helmRequired(l('required fixture'), l('')),
      reference: 'required "required fixture" ""',
      error: /required fixture/,
    },
    {
      name: 'fail',
      expression: f('fail', l('failure fixture')),
      reference: 'fail "failure fixture"',
      error: /failure fixture/,
    },
    {
      name: 'regex',
      expression: f('mustRegexMatch', l('['), l('abc')),
      reference: 'mustRegexMatch "[" "abc"',
      error: /error parsing regexp/,
    },
    {
      name: 'semver',
      expression: f('semverCompare', l('>=1.0.0'), l('invalid')),
      reference: 'semverCompare ">=1.0.0" "invalid"',
      error: /Invalid Semantic Version|invalid semantic version/i,
    },
    {
      name: 'division',
      expression: f('div', l(1), l(0)),
      reference: 'div 1 0',
      error: /integer divide by zero/,
    },
    {
      name: 'json',
      expression: f('mustFromJson', l('{')),
      reference: 'mustFromJson "{"',
      error: /unexpected end of JSON input/,
    },
  ];
  for (const row of cases) {
    const body = compileTemplateProgram([Template.emit(row.expression)]).body;
    const actual = await chart('typed-' + row.name, body);
    const expected = await chart(
      'reference-' + row.name,
      '{{ ' + row.reference + ' | mustToJson }}',
    );
    for (const path of [actual, expected]) assert.throws(() => render(path), row.error, row.name);
  }
  const valid = await chart(
    'required-zero-false',
    compileTemplateProgram([
      Template.emit(helmRequired(l('zero'), l(0))),
      Template.emit(helmRequired(l('false'), l(false))),
    ]).body,
  );
  assert.deepEqual(render(valid), [0, false]);
});

test('review: sorting a typed string slice does not mutate its lexical binding; nil slices retain upstream JSON', async (t) => {
  const { chart, render } = await setup(t);
  const program = compileTemplateProgram([
    Template.let(f('splitList', l(','), l('z,a,m')), (items) => [
      Template.emit(items.pipe('sortAlpha')),
      Template.emit(items),
      Template.emit(f('sortAlpha', items)),
      Template.emit(items),
    ]),
    Template.emit(f('concat', helmList(), helmList())),
    Template.emit(f('mustSlice', helmList(), l(0), l(0))),
  ]);
  const path = await chart('immutable-sort', program.body, program.definitions);
  assert.deepEqual(render(path), [
    ['a', 'm', 'z'],
    ['z', 'a', 'm'],
    ['a', 'm', 'z'],
    ['z', 'a', 'm'],
    null,
    null,
  ]);
});

test('review: unsupported epoch kinds fail instead of reading the clock, including piped arguments', async (t) => {
  const { chart, render } = await setup(t);
  const epoch = valuesRef<{ epoch: number }>().field('epoch');
  const expressions = [
    f('dateInZone', l('2006-01-02'), epoch, l('UTC')),
    l('UTC').pipe('dateInZone', l('2006-01-02'), epoch),
    f('dateInZone', l('2006-01-02'), f('int64', epoch), l('UTC')),
  ];
  for (const [i, expression] of expressions.entries()) {
    const path = await chart(
      'date-guard-' + i,
      compileTemplateProgram([Template.emit(expression)]).body,
    );
    if (i < 2) {
      assert.throws(
        () => render(path, '--set-string', 'epoch=invalid'),
        /Timonel: expected Helm time or integer epoch/,
      );
      assert.throws(
        () => render(path, '--set-json', 'epoch=1.5'),
        /Timonel: expected Helm time or integer epoch/,
      );
    }
    assert.deepEqual(render(path, '--set', 'epoch=0'), ['1970-01-01']);
  }
});

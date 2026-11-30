import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyHelmFunction,
  HelmContext,
  HelmMaps,
  helmFunction,
  helmList,
  literal,
  Template,
  TemplateHelper,
  TimonelError,
  serializeTemplates,
  valuesRef,
  type Expression,
} from 'timonel';

const reject = (fn: () => unknown) => assert.throws(fn, TimonelError);
test('closed function and pipeline registries reject unknown names, raw code, arities and unowned expressions', () => {
  for (const name of [
    'tpl',
    'include',
    'lookup',
    'call',
    'now',
    'env',
    'expandenv',
    'getHostByName',
    'set',
    'unset',
    'merge',
    'values',
    'constructor',
    '__proto__',
    'upper) }}{{ fail "x" }}',
  ]) {
    reject(() => Reflect.apply(helmFunction, undefined, [name, literal('x')]));
    reject(() => Reflect.apply(literal('x').pipe, literal('x'), [name]));
  }
  reject(() => Reflect.apply(helmFunction, undefined, ['upper']));
  reject(() => Reflect.apply(helmFunction, undefined, ['upper', literal('a'), literal('b')]));
  reject(() => Reflect.apply(helmFunction, undefined, ['upper', '{{ fail "raw" }}']));
  reject(() =>
    Reflect.apply(helmFunction, undefined, [
      'upper',
      { ast: { kind: 'literal', value: 'forged' } },
    ]),
  );
  reject(() => Reflect.apply(helmFunction, undefined, ['upper', new Proxy(literal('x'), {})]));
  reject(() =>
    Reflect.apply(helmFunction, undefined, [
      'add',
      ...Array.from({ length: 257 }, () => literal(1)),
    ]),
  );
  reject(() => Reflect.apply(literal(1).pipe, literal(1), ['seq', literal(1), literal(2)]));
  assert.equal(classifyHelmFunction('tpl'), 'dynamic-or-mutating');
  assert.equal(classifyHelmFunction('now'), 'nondeterministic');
  assert.equal(classifyHelmFunction('env'), 'excluded-upstream');
  assert.equal(classifyHelmFunction('unrecognized'), 'unresolved');
});

test('sequence expansion limits and recursive expression size limits reject before rendering', () => {
  const dynamic = valuesRef<{ count: number }>().field('count');
  for (const value of [-1, 1025, 1.5])
    reject(() => helmFunction('repeat', literal(value), literal('a')));
  reject(() => helmFunction('repeat', dynamic, literal('a')));
  reject(() => helmFunction('until', literal(10001)));
  reject(() => helmFunction('untilStep', literal(0), literal(10), literal(0)));
  reject(() => helmFunction('seq', literal(-10000), literal(10000)));
  reject(() => helmFunction('seq', literal(-10000)));
  let deep: Expression<string> = literal('x');
  for (let i = 0; i < 130; i++) deep = deep.pipe('upper');
  reject(() => serializeTemplates([Template.emit(deep)]));
  let wide: Expression<number> = literal(1);
  for (let i = 0; i < 15; i++) wide = helmFunction('add', wide, wide);
  reject(() => serializeTemplates([Template.emit(wide)]));
  reject(() => serializeTemplates([Template.emit(literal('x'.repeat(1024 * 1024)))]));
});

test('structured collections reject accessors, proxies, raw entries and oversized inputs', () => {
  let accessed = false;
  reject(() =>
    HelmMaps.dict({
      get bad() {
        accessed = true;
        return literal('x');
      },
    }),
  );
  assert.equal(accessed, false);
  reject(() =>
    HelmMaps.dict(
      new Proxy(
        { key: literal(1) },
        {
          ownKeys() {
            accessed = true;
            return ['key'];
          },
        },
      ),
    ),
  );
  assert.equal(accessed, false);
  reject(() => Reflect.apply(HelmMaps.dict, HelmMaps, [{ key: 'raw' }]));
  reject(() => Reflect.apply(HelmMaps.dict, HelmMaps, [Object.create({ key: literal(1) })]));
  reject(() => Reflect.apply(HelmMaps.dict, HelmMaps, [{ [Symbol('key')]: literal(1) }]));
  reject(() =>
    Reflect.apply(
      helmList,
      undefined,
      Array.from({ length: 257 }, () => literal(1)),
    ),
  );
  reject(() => HelmMaps.set(HelmMaps.dict({ a: literal(1) }), '\uD800', literal(1)));
  const key = '{{ fail "literal key" }}';
  const map = HelmMaps.dict({ [key]: literal('value') });
  assert.ok(serializeTemplates([Template.emit(map)]).includes(JSON.stringify(key)));
  const fields = { a: literal('original') };
  const frozen = HelmMaps.dict(fields);
  const before = serializeTemplates([Template.emit(frozen)]);
  Object.assign(fields, { a: literal('changed') });
  assert.equal(serializeTemplates([Template.emit(frozen)]), before);
});

test('file references and context members enforce closed paths and explicit helper scope', () => {
  for (const path of [
    'Chart.yaml',
    '../assets/x',
    'assets/../values.yaml',
    'assets//file',
    'assets/.hidden',
    'assets/*',
    'assets/a\\b',
  ]) {
    reject(() => HelmContext.files.get(path));
  }
  for (const pattern of [
    '**',
    'assets/[',
    'assets/{a,b}',
    'assets/a**b',
    'assets/**/a',
    'assets/../*',
    'assets/\\*',
  ]) {
    reject(() => HelmContext.files.glob(pattern));
  }
  for (const pattern of ['assets/**', 'assets/a**', 'assets/config/**']) {
    reject(() => HelmContext.files.asConfig(pattern));
    reject(() => HelmContext.files.asSecrets(pattern));
  }
  reject(() => HelmContext.capabilities.hasApi('x" }}{{ fail "bad"'));
  reject(() => HelmContext.hasSubchart('../chart'));
  const helper = new TemplateHelper<string>('fixture.context', () => [
    Template.emit(HelmContext.release.name),
  ]);
  reject(() => serializeTemplates([helper.invoke(literal('argument'))]));
  assert.doesNotThrow(() =>
    serializeTemplates([Template.emit(HelmContext.files.glob('assets/**'))]),
  );
  assert.doesNotThrow(() =>
    serializeTemplates([Template.emit(HelmContext.files.asConfig('assets/config/*'))]),
  );
});

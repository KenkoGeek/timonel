import {
  type Expression,
  type HelmMap,
  type HelmBytes,
  type HelmTime,
  HelmContext as c,
  HelmMaps as m,
  helmFunction as f,
  helmList,
  helmRequired,
  literal as l,
  valuesRef,
} from 'timonel';

const values = valuesRef<{
  name: string;
  count: number;
  maybe: string | null;
  map: Record<string, string>;
}>();
const name: Expression<string> = values.field('name').pipe('trim').pipe('upper');
const count: Expression<number> = f('add', values.field('count'), l(1), l(2));
const map: Expression<HelmMap> = m.mergeOverwrite(m.dict({ name }), values.field('map'));
const bytes: Expression<HelmBytes> = c.files.getBytes('assets/data.txt');
const time: Expression<HelmTime> = f('mustToDate', l('2006-01-02'), l('2024-01-01'));
const required: Expression<string> = helmRequired(l('missing'), values.field('maybe'));
const list = helmList(l('text'), l(2));
const first: Expression<string | number> = list.at(l(0));
void [count, map, bytes, time, required, first, c.chart.dependencies.at(l(0)).field('Name')];

// @ts-expect-error Wrong numeric argument.
f('add', l('one'), l(2));
// @ts-expect-error Arity is part of the typed signature.
f('upper', l('a'), l('b'));
// @ts-expect-error No arbitrary function names.
f('arbitraryFunction', l('a'));
// @ts-expect-error Raw template input is never accepted.
f('tpl', l('{{ .Values }}'), values);
// @ts-expect-error No direct mutation.
f('set', map, l('key'), l(1));
// @ts-expect-error No direct unordered map values.
f('values', map);
// @ts-expect-error No nondeterministic clock.
f('now');
// @ts-expect-error No ambient network access.
f('getHostByName', l('example.invalid'));
// @ts-expect-error No environment lookup.
f('env', l('SECRET'));
// @ts-expect-error No dynamically evaluated function.
f('call', name);
// @ts-expect-error String expressions are not numbers.
name.pipe('sub', l(2));
// @ts-expect-error Pipeline cannot supply an argument for a zero-argument function.
name.pipe('hello');
// @ts-expect-error Ambiguous seq pipelines are not supported.
count.pipe('seq', l(1), l(2));
// @ts-expect-error Wrong prefix operand.
name.pipe('replace', l(1), l('a'));
// @ts-expect-error Unknown return cannot pretend to be a string.
const parsed: Expression<string> = f('mustFromJson', l('"x"'));
// @ts-expect-error Merged member types are not fabricated.
const merged: Expression<string> = map.field('name');
// @ts-expect-error Opaque byte slices are not strings.
const text: Expression<string> = bytes;
// @ts-expect-error Date values are opaque, not JS numbers.
const epoch: Expression<number> = time;
// @ts-expect-error Map operands must be deferred maps.
m.merge(l(1), map);
// @ts-expect-error Dictionary entries require expressions.
m.dict({ key: 'raw' });
// @ts-expect-error Unknown metadata member.
void c.chart.missing;
// @ts-expect-error Wrong capability argument.
c.capabilities.hasApi(l('apps/v1'));
void [parsed, merged, text, epoch];

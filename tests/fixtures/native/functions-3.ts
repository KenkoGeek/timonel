import { helmFunction as f, helmList, HelmMaps, literal as l } from 'timonel';
import type { FunctionCase } from './function-case.ts';
export function functionCases3(): readonly FunctionCase[] {
  const a = helmList(l('b'), l('a'), l('b'), l(''));
  const numbers = helmList(l(3), l(1), l(2), l(3));
  const map = HelmMaps.dict({ a: l(2), b: l('text') });
  const url = HelmMaps.dict({ scheme: l('https'), host: l('example.invalid'), path: l('/path') });
  const time = f('mustToDate', l('2006-01-02'), l('2024-02-29'));
  const duration = f('mustToDuration', l('90s'));
  return [
    { name: 'int64', expression: f('int64', l('42')), reference: 'int64 "42"' },
    { name: 'float64', expression: f('float64', l('42')), reference: 'float64 "42"' },
    { name: 'toDecimal', expression: f('toDecimal', l('0755')), reference: 'toDecimal "0755"' },
    {
      name: 'default',
      expression: f('default', l('fallback'), l('')),
      reference: 'default "fallback" ""',
    },
    {
      name: 'coalesce',
      expression: f('coalesce', l(''), l('fallback'), l('other')),
      reference: 'coalesce "" "fallback" "other"',
    },
    {
      name: 'ternary',
      expression: f('ternary', l('yes'), l('no'), l(false)),
      reference: 'ternary "yes" "no" false',
    },
    {
      name: 'deepEqual',
      expression: f('deepEqual', a, a),
      reference: 'deepEqual (list "b" "a" "b" "") (list "b" "a" "b" "")',
    },
    { name: 'kindIs', expression: f('kindIs', l('int'), l(42)), reference: 'kindIs "int" 42' },
    { name: 'typeIs', expression: f('typeIs', l('int'), l(42)), reference: 'typeIs "int" 42' },
    {
      name: 'typeIsLike',
      expression: f('typeIsLike', l('int'), l(42)),
      reference: 'typeIsLike "int" 42',
    },
    {
      name: 'urlParse',
      expression: f('urlParse', l('https://example.invalid:8443/path?q=1')),
      reference: 'urlParse "https://example.invalid:8443/path?q=1"',
    },
    {
      name: 'urlJoin',
      expression: f('urlJoin', url),
      reference: 'urlJoin (dict "scheme" "https" "host" "example.invalid" "path" "/path")',
    },
    {
      name: 'get',
      expression: f('get', map, l('a')),
      reference: 'get (dict "a" 2 "b" "text") "a"',
    },
    {
      name: 'append',
      expression: f('append', numbers, l(9)),
      reference: 'append (list 3 1 2 3) 9',
    },
    { name: 'push', expression: f('push', numbers, l(9)), reference: 'push (list 3 1 2 3) 9' },
    {
      name: 'mustAppend',
      expression: f('mustAppend', numbers, l(9)),
      reference: 'mustAppend (list 3 1 2 3) 9',
    },
    {
      name: 'mustPush',
      expression: f('mustPush', numbers, l(9)),
      reference: 'mustPush (list 3 1 2 3) 9',
    },
    {
      name: 'prepend',
      expression: f('prepend', numbers, l(9)),
      reference: 'prepend (list 3 1 2 3) 9',
    },
    {
      name: 'mustPrepend',
      expression: f('mustPrepend', numbers, l(9)),
      reference: 'mustPrepend (list 3 1 2 3) 9',
    },
    { name: 'first', expression: f('first', a), reference: 'first (list "b" "a" "b" "")' },
    {
      name: 'mustFirst',
      expression: f('mustFirst', a),
      reference: 'mustFirst (list "b" "a" "b" "")',
    },
    { name: 'last', expression: f('last', a), reference: 'last (list "b" "a" "b" "")' },
    { name: 'mustLast', expression: f('mustLast', a), reference: 'mustLast (list "b" "a" "b" "")' },
    { name: 'rest', expression: f('rest', a), reference: 'rest (list "b" "a" "b" "")' },
    { name: 'mustRest', expression: f('mustRest', a), reference: 'mustRest (list "b" "a" "b" "")' },
    { name: 'initial', expression: f('initial', a), reference: 'initial (list "b" "a" "b" "")' },
    {
      name: 'mustInitial',
      expression: f('mustInitial', a),
      reference: 'mustInitial (list "b" "a" "b" "")',
    },
    { name: 'reverse', expression: f('reverse', a), reference: 'reverse (list "b" "a" "b" "")' },
    {
      name: 'mustReverse',
      expression: f('mustReverse', a),
      reference: 'mustReverse (list "b" "a" "b" "")',
    },
    { name: 'uniq', expression: f('uniq', a), reference: 'uniq (list "b" "a" "b" "")' },
    { name: 'mustUniq', expression: f('mustUniq', a), reference: 'mustUniq (list "b" "a" "b" "")' },
    { name: 'compact', expression: f('compact', a), reference: 'compact (list "b" "a" "b" "")' },
    {
      name: 'mustCompact',
      expression: f('mustCompact', a),
      reference: 'mustCompact (list "b" "a" "b" "")',
    },
    {
      name: 'without',
      expression: f('without', a, l('b')),
      reference: 'without (list "b" "a" "b" "") "b"',
    },
    {
      name: 'mustWithout',
      expression: f('mustWithout', a, l('b')),
      reference: 'mustWithout (list "b" "a" "b" "") "b"',
    },
    { name: 'has', expression: f('has', l('a'), a), reference: 'has "a" (list "b" "a" "b" "")' },
    {
      name: 'mustHas',
      expression: f('mustHas', l('a'), a),
      reference: 'mustHas "a" (list "b" "a" "b" "")',
    },
    {
      name: 'slice',
      expression: f('slice', numbers, l(1), l(3)),
      reference: 'slice (list 3 1 2 3) 1 3',
    },
    {
      name: 'mustSlice',
      expression: f('mustSlice', numbers, l(1), l(3)),
      reference: 'mustSlice (list 3 1 2 3) 1 3',
    },
    {
      name: 'concat',
      expression: f('concat', numbers, numbers),
      reference: 'concat (list 3 1 2 3) (list 3 1 2 3)',
    },
    { name: 'chunk', expression: f('chunk', l(2), numbers), reference: 'chunk 2 (list 3 1 2 3)' },
    {
      name: 'mustChunk',
      expression: f('mustChunk', l(2), numbers),
      reference: 'mustChunk 2 (list 3 1 2 3)',
    },
    {
      name: 'deepCopy',
      expression: f('deepCopy', map),
      reference: 'deepCopy (dict "a" 2 "b" "text")',
    },
    {
      name: 'mustDeepCopy',
      expression: f('mustDeepCopy', map),
      reference: 'mustDeepCopy (dict "a" 2 "b" "text")',
    },
    { name: 'duration', expression: f('duration', l('90s')), reference: 'duration "90s"' },
    {
      name: 'durationRound',
      expression: f('durationRound', l('90s')),
      reference: 'durationRound "90s"',
    },
    {
      name: 'durationSeconds',
      expression: f('durationSeconds', duration),
      reference: 'durationSeconds (mustToDuration "90s")',
    },
    {
      name: 'durationMilliseconds',
      expression: f('durationMilliseconds', duration),
      reference: 'durationMilliseconds (mustToDuration "90s")',
    },
    {
      name: 'durationMicroseconds',
      expression: f('durationMicroseconds', duration),
      reference: 'durationMicroseconds (mustToDuration "90s")',
    },
    {
      name: 'durationNanoseconds',
      expression: f('durationNanoseconds', duration),
      reference: 'durationNanoseconds (mustToDuration "90s")',
    },
    {
      name: 'durationMinutes',
      expression: f('durationMinutes', duration),
      reference: 'durationMinutes (mustToDuration "90s")',
    },
    {
      name: 'durationHours',
      expression: f('durationHours', duration),
      reference: 'durationHours (mustToDuration "90s")',
    },
    {
      name: 'durationDays',
      expression: f('durationDays', duration),
      reference: 'durationDays (mustToDuration "90s")',
    },
    {
      name: 'durationWeeks',
      expression: f('durationWeeks', duration),
      reference: 'durationWeeks (mustToDuration "90s")',
    },
    {
      name: 'durationRoundTo',
      expression: f('durationRoundTo', duration, l('1m')),
      reference: 'durationRoundTo (mustToDuration "90s") "1m"',
    },
    {
      name: 'durationTruncateTo',
      expression: f('durationTruncateTo', duration, l('1m')),
      reference: 'durationTruncateTo (mustToDuration "90s") "1m"',
    },
    {
      name: 'mustToDuration',
      expression: f('mustToDuration', l('90s')),
      reference: 'mustToDuration "90s"',
    },
    {
      name: 'mustToDate',
      expression: f('mustToDate', l('2006-01-02'), l('2024-02-29')),
      reference: 'mustToDate "2006-01-02" "2024-02-29"',
    },
    {
      name: 'toDate',
      expression: f('toDate', l('2006-01-02'), l('2024-02-29')),
      reference: 'toDate "2006-01-02" "2024-02-29"',
    },
    {
      name: 'mustDateModify',
      expression: f('mustDateModify', l('24h'), time),
      reference: 'mustDateModify "24h" (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'must_date_modify',
      expression: f('must_date_modify', l('24h'), time),
      reference: 'must_date_modify "24h" (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'dateModify',
      expression: f('dateModify', l('24h'), time),
      reference: 'dateModify "24h" (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'date_modify',
      expression: f('date_modify', l('24h'), time),
      reference: 'date_modify "24h" (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'unixEpoch',
      expression: f('unixEpoch', time),
      reference: 'unixEpoch (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'date',
      expression: f('date', l('2006-01-02'), time),
      reference: 'date "2006-01-02" (mustToDate "2006-01-02" "2024-02-29")',
    },
  ];
}

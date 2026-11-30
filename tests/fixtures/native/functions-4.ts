import { createCipheriv } from 'node:crypto';
import { Expression, helmFunction as f, literal as l } from 'timonel';
import type { FunctionCase } from './function-case.ts';
export function functionCases4(): readonly FunctionCase[] {
  const time = f('mustToDate', l('2006-01-02'), l('2024-02-29'));
  const key = Buffer.alloc(32);
  key.write('fixture-key');
  const iv = Buffer.alloc(16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const ciphertext = Buffer.concat([
    iv,
    cipher.update('fixture plaintext'),
    cipher.final(),
  ]).toString('base64');
  return [
    {
      name: 'htmlDate',
      expression: f('htmlDate', time),
      reference: 'htmlDate (mustToDate "2006-01-02" "2024-02-29")',
    },
    {
      name: 'htmlDateInZone',
      expression: f('htmlDateInZone', time, l('UTC')),
      reference: 'htmlDateInZone (mustToDate "2006-01-02" "2024-02-29") "UTC"',
    },
    { name: 'hello', expression: f('hello'), reference: 'hello' },
    { name: 'print', expression: f('print', l('one'), l(2)), reference: 'print "one" 2' },
    { name: 'println', expression: f('println', l('one'), l(2)), reference: 'println "one" 2' },
    {
      name: 'printf',
      expression: f('printf', l('%s'), l('hello')),
      reference: 'printf "%s" "hello"',
    },
    { name: 'repeat', expression: f('repeat', l(3), l('ab')), reference: 'repeat 3 "ab"' },
    { name: 'until', expression: f('until', l(5)), reference: 'until 5' },
    {
      name: 'untilStep',
      expression: f('untilStep', l(1), l(8), l(2)),
      reference: 'untilStep 1 8 2',
    },
    { name: 'seq', expression: f('seq', l(1), l(2), l(7)), reference: 'seq 1 2 7' },
    { name: 'seq-one', expression: f('seq', l(4)), reference: 'seq 4' },
    { name: 'seq-two', expression: f('seq', l(4), l(1)), reference: 'seq 4 1' },
    { name: 'eq', expression: Expression.equal(l(2), l(2)), reference: 'eq 2 2' },
    {
      name: 'decryptAES',
      expression: f('decryptAES', l('fixture-key'), l(ciphertext)),
      reference: 'decryptAES "fixture-key" ' + JSON.stringify(ciphertext),
    },
    { name: 'pipeline-sub', expression: l(3).pipe('sub', l(10)), reference: '3 | sub 10' },
    {
      name: 'pipeline-replace',
      expression: l('a-a').pipe('replace', l('a'), l('b')),
      reference: '"a-a" | replace "a" "b"',
    },
    {
      name: 'pipeline-chain',
      expression: l(' ab ').pipe('trim').pipe('upper'),
      reference: '" ab " | trim | upper',
    },
    {
      name: 'pipeline-regex',
      expression: l('abc').pipe('mustRegexMatch', l('^a')),
      reference: '"abc" | mustRegexMatch "^a"',
    },
  ];
}

import { helmFunction as f, helmList, HelmMaps, literal as l } from 'timonel';
import type { FunctionCase } from './function-case.ts';
export function functionCases2(): readonly FunctionCase[] {
  const a = helmList(l('b'), l('a'), l('b'), l(''));
  const map = HelmMaps.dict({ a: l(2), b: l('text') });
  return [
    {
      name: 'regexFindAll',
      expression: f('regexFindAll', l('[0-9]+'), l('a1b22c'), l(-1)),
      reference: 'regexFindAll "[0-9]+" "a1b22c" -1',
    },
    {
      name: 'mustRegexSplit',
      expression: f('mustRegexSplit', l('[0-9]+'), l('a1b22c'), l(-1)),
      reference: 'mustRegexSplit "[0-9]+" "a1b22c" -1',
    },
    {
      name: 'regexSplit',
      expression: f('regexSplit', l('[0-9]+'), l('a1b22c'), l(-1)),
      reference: 'regexSplit "[0-9]+" "a1b22c" -1',
    },
    {
      name: 'mustRegexReplaceAll',
      expression: f('mustRegexReplaceAll', l('[0-9]+'), l('a1b22c'), l('x')),
      reference: 'mustRegexReplaceAll "[0-9]+" "a1b22c" "x"',
    },
    {
      name: 'regexReplaceAll',
      expression: f('regexReplaceAll', l('[0-9]+'), l('a1b22c'), l('x')),
      reference: 'regexReplaceAll "[0-9]+" "a1b22c" "x"',
    },
    {
      name: 'mustRegexReplaceAllLiteral',
      expression: f('mustRegexReplaceAllLiteral', l('[0-9]+'), l('a1b22c'), l('x')),
      reference: 'mustRegexReplaceAllLiteral "[0-9]+" "a1b22c" "x"',
    },
    {
      name: 'regexReplaceAllLiteral',
      expression: f('regexReplaceAllLiteral', l('[0-9]+'), l('a1b22c'), l('x')),
      reference: 'regexReplaceAllLiteral "[0-9]+" "a1b22c" "x"',
    },
    {
      name: 'regexQuoteMeta',
      expression: f('regexQuoteMeta', l('[a-z]+')),
      reference: 'regexQuoteMeta "[a-z]+"',
    },
    { name: 'b64enc', expression: f('b64enc', l('hello')), reference: 'b64enc "hello"' },
    { name: 'b32enc', expression: f('b32enc', l('hello')), reference: 'b32enc "hello"' },
    { name: 'sha1sum', expression: f('sha1sum', l('hello')), reference: 'sha1sum "hello"' },
    { name: 'sha256sum', expression: f('sha256sum', l('hello')), reference: 'sha256sum "hello"' },
    { name: 'sha512sum', expression: f('sha512sum', l('hello')), reference: 'sha512sum "hello"' },
    {
      name: 'adler32sum',
      expression: f('adler32sum', l('hello')),
      reference: 'adler32sum "hello"',
    },
    { name: 'b64dec', expression: f('b64dec', l('aGVsbG8=')), reference: 'b64dec "aGVsbG8="' },
    { name: 'b32dec', expression: f('b32dec', l('NBSWY3DP')), reference: 'b32dec "NBSWY3DP"' },
    { name: 'toString', expression: f('toString', l(42)), reference: 'toString 42' },
    { name: 'kindOf', expression: f('kindOf', l(42)), reference: 'kindOf 42' },
    { name: 'typeOf', expression: f('typeOf', l(42)), reference: 'typeOf 42' },
    { name: 'toJson', expression: f('toJson', map), reference: 'toJson (dict "a" 2 "b" "text")' },
    {
      name: 'mustToJson',
      expression: f('mustToJson', map),
      reference: 'mustToJson (dict "a" 2 "b" "text")',
    },
    {
      name: 'toPrettyJson',
      expression: f('toPrettyJson', map),
      reference: 'toPrettyJson (dict "a" 2 "b" "text")',
    },
    {
      name: 'mustToPrettyJson',
      expression: f('mustToPrettyJson', map),
      reference: 'mustToPrettyJson (dict "a" 2 "b" "text")',
    },
    {
      name: 'toRawJson',
      expression: f('toRawJson', map),
      reference: 'toRawJson (dict "a" 2 "b" "text")',
    },
    {
      name: 'mustToRawJson',
      expression: f('mustToRawJson', map),
      reference: 'mustToRawJson (dict "a" 2 "b" "text")',
    },
    { name: 'toYaml', expression: f('toYaml', map), reference: 'toYaml (dict "a" 2 "b" "text")' },
    {
      name: 'mustToYaml',
      expression: f('mustToYaml', map),
      reference: 'mustToYaml (dict "a" 2 "b" "text")',
    },
    {
      name: 'toYamlPretty',
      expression: f('toYamlPretty', map),
      reference: 'toYamlPretty (dict "a" 2 "b" "text")',
    },
    { name: 'toToml', expression: f('toToml', map), reference: 'toToml (dict "a" 2 "b" "text")' },
    {
      name: 'mustToToml',
      expression: f('mustToToml', map),
      reference: 'mustToToml (dict "a" 2 "b" "text")',
    },
    {
      name: 'fromJson',
      expression: f('fromJson', l('{"a":2}')),
      reference: 'fromJson "{\\"a\\":2}"',
    },
    {
      name: 'mustFromJson',
      expression: f('mustFromJson', l('{"a":2}')),
      reference: 'mustFromJson "{\\"a\\":2}"',
    },
    { name: 'fromYaml', expression: f('fromYaml', l('a: 2')), reference: 'fromYaml "a: 2"' },
    { name: 'fromToml', expression: f('fromToml', l('a = 2')), reference: 'fromToml "a = 2"' },
    {
      name: 'fromJsonArray',
      expression: f('fromJsonArray', l('[1,2]')),
      reference: 'fromJsonArray "[1,2]"',
    },
    {
      name: 'fromYamlArray',
      expression: f('fromYamlArray', l('- 1\n- 2')),
      reference: 'fromYamlArray "- 1\\n- 2"',
    },
    {
      name: 'hasKey',
      expression: f('hasKey', map, l('a')),
      reference: 'hasKey (dict "a" 2 "b" "text") "a"',
    },
    { name: 'len', expression: f('len', a), reference: 'len (list "b" "a" "b" "")' },
    {
      name: 'required',
      expression: f('required', l('missing'), l('present')),
      reference: 'required "missing" "present"',
    },
    {
      name: 'dateInZone',
      expression: f('dateInZone', l('2006-01-02'), l(0), l('UTC')),
      reference: 'dateInZone "2006-01-02" 0 "UTC"',
    },
    {
      name: 'date_in_zone',
      expression: f('date_in_zone', l('2006-01-02'), l(0), l('UTC')),
      reference: 'date_in_zone "2006-01-02" 0 "UTC"',
    },
    {
      name: 'abbrev',
      expression: f('abbrev', l(5), l('hello world')),
      reference: 'abbrev 5 "hello world"',
    },
    {
      name: 'trunc',
      expression: f('trunc', l(5), l('hello world')),
      reference: 'trunc 5 "hello world"',
    },
    {
      name: 'indent',
      expression: f('indent', l(5), l('hello world')),
      reference: 'indent 5 "hello world"',
    },
    {
      name: 'nindent',
      expression: f('nindent', l(5), l('hello world')),
      reference: 'nindent 5 "hello world"',
    },
    {
      name: 'wrap',
      expression: f('wrap', l(5), l('hello world')),
      reference: 'wrap 5 "hello world"',
    },
    {
      name: 'abbrevboth',
      expression: f('abbrevboth', l(3), l(8), l('hello world')),
      reference: 'abbrevboth 3 8 "hello world"',
    },
    {
      name: 'substr',
      expression: f('substr', l(1), l(4), l('hello')),
      reference: 'substr 1 4 "hello"',
    },
    {
      name: 'wrapWith',
      expression: f('wrapWith', l(5), l('|'), l('hello world')),
      reference: 'wrapWith 5 "|" "hello world"',
    },
    { name: 'base', expression: f('base', l('/a/../b/c.txt')), reference: 'base "/a/../b/c.txt"' },
    { name: 'dir', expression: f('dir', l('/a/../b/c.txt')), reference: 'dir "/a/../b/c.txt"' },
    {
      name: 'clean',
      expression: f('clean', l('/a/../b/c.txt')),
      reference: 'clean "/a/../b/c.txt"',
    },
    { name: 'ext', expression: f('ext', l('/a/../b/c.txt')), reference: 'ext "/a/../b/c.txt"' },
    {
      name: 'osBase',
      expression: f('osBase', l('/a/../b/c.txt')),
      reference: 'osBase "/a/../b/c.txt"',
    },
    {
      name: 'osDir',
      expression: f('osDir', l('/a/../b/c.txt')),
      reference: 'osDir "/a/../b/c.txt"',
    },
    {
      name: 'osClean',
      expression: f('osClean', l('/a/../b/c.txt')),
      reference: 'osClean "/a/../b/c.txt"',
    },
    {
      name: 'osExt',
      expression: f('osExt', l('/a/../b/c.txt')),
      reference: 'osExt "/a/../b/c.txt"',
    },
    {
      name: 'isAbs',
      expression: f('isAbs', l('/a/../b/c.txt')),
      reference: 'isAbs "/a/../b/c.txt"',
    },
    {
      name: 'osIsAbs',
      expression: f('osIsAbs', l('/a/../b/c.txt')),
      reference: 'osIsAbs "/a/../b/c.txt"',
    },
    { name: 'html', expression: f('html', l('<x>&"')), reference: 'html "<x>&\\""' },
    { name: 'js', expression: f('js', l('<x>&"')), reference: 'js "<x>&\\""' },
    { name: 'urlquery', expression: f('urlquery', l('<x>&"')), reference: 'urlquery "<x>&\\""' },
    {
      name: 'plural',
      expression: f('plural', l('one'), l('many'), l(2)),
      reference: 'plural "one" "many" 2',
    },
    { name: 'atoi', expression: f('atoi', l('42')), reference: 'atoi "42"' },
    { name: 'int', expression: f('int', l('42')), reference: 'int "42"' },
  ];
}

import type { ExpressionNode } from '../../contracts/expressions.js';
import { TimonelError } from '../../contracts/diagnostics.js';

import type { FunctionName, PublicFunctionName } from './function-signatures.js';
export type {
  FunctionName,
  PublicFunctionName,
  FunctionInvocation,
  FunctionResult,
  PipelineInvocation,
  HelmTime,
  HelmDuration,
  HelmSemver,
} from './function-signatures.js';

const arities = Object.freeze({
  eq: 2,
  not: 1,
  and: 2,
  or: 2,
  empty: 1,
  upper: 1,
  lower: 1,
  trim: 1,
  trimAll: 2,
  trimPrefix: 2,
  trimSuffix: 2,
  nospace: 1,
  snakecase: 1,
  camelcase: 1,
  kebabcase: 1,
  contains: 2,
  hasPrefix: 2,
  hasSuffix: 2,
  replace: 3,
  quote: 1,
  squote: 1,
  splitList: 2,
  join: 2,
  sortAlpha: 1,
  add: 2,
  sub: 2,
  mul: 2,
  div: 2,
  mod: 2,
  addf: 2,
  subf: 2,
  mulf: 2,
  divf: 2,
  ceil: 1,
  floor: 1,
  max: 2,
  min: 2,
  semverCompare: 2,
  mustRegexMatch: 2,
  mustRegexFind: 2,
  mustRegexReplaceAll: 3,
  mustRegexReplaceAllLiteral: 3,
  b64enc: 1,
  b64dec: 1,
  b32enc: 1,
  b32dec: 1,
  sha1sum: 1,
  sha256sum: 1,
  adler32sum: 1,
  toString: 1,
  mustToJson: 1,
  mustToYaml: 1,
  mustToToml: 1,
  toYamlPretty: 1,
  hasKey: 2,
  len: 1,
  required: 2,
  fail: 1,
  dateInZone: 3,
  abbrev: 2,
  trunc: 2,
  indent: 2,
  nindent: 2,
  wrap: 2,
  abbrevboth: 3,
  substr: 3,
  wrapWith: 3,
  title: 1,
  untitle: 1,
  swapcase: 1,
  initials: 1,
  sha512sum: 1,
  regexQuoteMeta: 1,
  base: 1,
  dir: 1,
  clean: 1,
  ext: 1,
  osBase: 1,
  osDir: 1,
  osClean: 1,
  osExt: 1,
  html: 1,
  js: 1,
  urlquery: 1,
  trimall: 2,
  plural: 3,
  split: 2,
  splitn: 3,
  toStrings: 1,
  atoi: 1,
  toDecimal: 1,
  int: 1,
  int64: 1,
  float64: 1,
  add1: 1,
  add1f: 1,
  biggest: 2,
  maxf: 2,
  minf: 2,
  round: 2,
  lt: 2,
  le: 2,
  gt: 2,
  ge: 2,
  ne: 2,
  all: 2,
  any: 2,
  default: 2,
  coalesce: 2,
  ternary: 3,
  deepEqual: 2,
  kindOf: 1,
  typeOf: 1,
  kindIs: 2,
  typeIs: 2,
  typeIsLike: 2,
  regexMatch: 2,
  regexFind: 2,
  regexFindAll: 3,
  regexSplit: 3,
  mustRegexFindAll: 3,
  mustRegexSplit: 3,
  regexReplaceAll: 3,
  regexReplaceAllLiteral: 3,
  toJson: 1,
  toPrettyJson: 1,
  toRawJson: 1,
  mustToPrettyJson: 1,
  mustToRawJson: 1,
  toYaml: 1,
  toToml: 1,
  fromJson: 1,
  fromYaml: 1,
  fromToml: 1,
  urlParse: 1,
  fromJsonArray: 1,
  fromYamlArray: 1,
  mustFromJson: 1,
  urlJoin: 1,
  isAbs: 1,
  osIsAbs: 1,
  get: 2,
  mustAppend: 2,
  mustPush: 2,
  append: 2,
  push: 2,
  mustPrepend: 2,
  prepend: 2,
  mustFirst: 1,
  first: 1,
  mustLast: 1,
  last: 1,
  mustRest: 1,
  rest: 1,
  mustInitial: 1,
  initial: 1,
  mustReverse: 1,
  reverse: 1,
  mustUniq: 1,
  uniq: 1,
  mustCompact: 1,
  compact: 1,
  mustWithout: 2,
  without: 2,
  has: 2,
  mustHas: 2,
  mustSlice: 3,
  slice: 3,
  concat: 2,
  chunk: 2,
  mustChunk: 2,
  deepCopy: 1,
  mustDeepCopy: 1,
  duration: 1,
  durationRound: 1,
  durationSeconds: 1,
  durationMilliseconds: 1,
  durationMicroseconds: 1,
  durationNanoseconds: 1,
  durationMinutes: 1,
  durationHours: 1,
  durationDays: 1,
  durationWeeks: 1,
  mustToDuration: 1,
  durationRoundTo: 2,
  durationTruncateTo: 2,
  mustToDate: 2,
  mustDateModify: 2,
  must_date_modify: 2,
  dateModify: 2,
  date_modify: 2,
  unixEpoch: 1,
  date: 2,
  htmlDate: 1,
  htmlDateInZone: 2,
  hello: 0,
  print: 1,
  println: 1,
  printf: 2,
  cat: 2,
  date_in_zone: 3,
  toDate: 2,
  semver: 1,
  repeat: 2,
  until: 1,
  untilStep: 3,
  seq: 3,
  decryptAES: 2,
} satisfies Record<FunctionName, number>);

const variadicMin = Object.freeze({
  add: 2,
  addf: 2,
  mul: 2,
  mulf: 2,
  subf: 2,
  divf: 2,
  biggest: 2,
  min: 2,
  max: 2,
  minf: 2,
  maxf: 2,
  and: 2,
  or: 2,
  all: 2,
  any: 2,
  cat: 1,
  quote: 1,
  squote: 1,
  coalesce: 1,
  print: 1,
  println: 1,
});
/** @internal Reject unknown names, invalid arity and source-code injection. */
export function assertFunction(name: unknown, count: number): asserts name is FunctionName {
  if (
    typeof name !== 'string' ||
    !Object.hasOwn(arities, name) ||
    count > 256 ||
    (name === 'seq'
      ? count < 1 || count > 3
      : name === 'round'
        ? count < 2 || count > 3
        : Object.hasOwn(variadicMin, name)
          ? count < variadicMin[name as keyof typeof variadicMin]
          : arities[name as FunctionName] !== count)
  )
    throw new TimonelError('INVALID_INPUT');
}

/** @internal Pipelines use the fixed final-argument profile, not arbitrary variadic overloads. */
export function assertPipeline(name: unknown, count: number): asserts name is PublicFunctionName {
  if (
    typeof name !== 'string' ||
    name === 'eq' ||
    name === 'seq' ||
    !Object.hasOwn(arities, name) ||
    count === 0 ||
    arities[name as FunctionName] !== count
  )
    throw new TimonelError('INVALID_INPUT');
}

/** @internal Bound compiler-admitted sequence sizes without evaluating deferred values. */
export function assertExpansion(name: FunctionName, args: readonly ExpressionNode[]): void {
  const limit = 10000;
  const integer = (index: number): number => {
    const node = args[index];
    if (
      node?.kind !== 'literal' ||
      typeof node.value !== 'number' ||
      !Number.isInteger(node.value) ||
      Math.abs(node.value) > limit
    )
      throw new TimonelError('INVALID_INPUT');
    return node.value;
  };
  if (name === 'repeat') {
    if (integer(0) < 0 || integer(0) > 1024) throw new TimonelError('INVALID_INPUT');
  } else if (name === 'until') {
    integer(0);
  } else if (name === 'untilStep') {
    const start = integer(0),
      end = integer(1),
      step = integer(2);
    if (step === 0 || Math.ceil(Math.abs(end - start) / Math.abs(step)) > limit)
      throw new TimonelError('INVALID_INPUT');
  } else if (name === 'seq') {
    const start = integer(0);
    if (args.length === 1) {
      if (Math.abs(start - 1) + 1 > limit) throw new TimonelError('INVALID_INPUT');
      return;
    }
    const second = integer(1);
    const end = args.length === 3 ? integer(2) : second;
    const step = args.length === 3 ? second : 1;
    if (step === 0 || Math.ceil(Math.abs(end - start) / Math.abs(step)) + 1 > limit)
      throw new TimonelError('INVALID_INPUT');
  }
}

/** Classification of an atomic upstream capability, not a parity assertion. */
export type FunctionClass =
  | 'deterministic-profile'
  | 'contextual-profile'
  | 'nondeterministic'
  | 'dynamic-or-mutating'
  | 'excluded-upstream'
  | 'structured-profile'
  | 'unresolved';

const nondeterministic = new Set([
  'now',
  'ago',
  'randAlphaNum',
  'randAlpha',
  'randAscii',
  'randNumeric',
  'randBytes',
  'uuidv4',
  'shuffle',
  'getHostByName',
  'encryptAES',
  'bcrypt',
  'htpasswd',
  'genPrivateKey',
  'genCA',
  'genCAWithKey',
  'genSelfSignedCert',
  'genSelfSignedCertWithKey',
  'genSignedCert',
  'genSignedCertWithKey',
  'randInt',
]);
const dynamic = new Set([
  'tpl',
  'include',
  'lookup',
  'call',
  'set',
  'unset',
  'merge',
  'mergeOverwrite',
  'mustMerge',
  'mustMergeOverwrite',
]);
/** Classify names from the pinned inventory; unknown/unimplemented rows stay unresolved. */
export function classifyHelmFunction(name: string): FunctionClass {
  if (name === 'env' || name === 'expandenv') return 'excluded-upstream';
  if (nondeterministic.has(name)) return 'nondeterministic';
  if (dynamic.has(name)) return 'dynamic-or-mutating';
  if (['dict', 'dig', 'list', 'tuple', 'index', 'pick', 'omit', 'pluck'].includes(name))
    return 'structured-profile';
  if (name === 'keys' || name === 'values') return 'nondeterministic';
  if (
    name === 'required' ||
    ['printf', 'print', 'println', 'toString', 'toStrings'].includes(name) ||
    name === 'dateInZone' ||
    name === 'date_in_zone' ||
    name === 'toDate' ||
    name === 'date' ||
    name === 'htmlDate' ||
    name === 'htmlDateInZone' ||
    name === 'mustToDate' ||
    name === 'dateModify' ||
    name === 'date_modify' ||
    name === 'mustDateModify' ||
    name === 'must_date_modify' ||
    name === 'unixEpoch' ||
    name.startsWith('os')
  )
    return Object.hasOwn(arities, name) ? 'contextual-profile' : 'unresolved';
  if (Object.hasOwn(arities, name)) return 'deterministic-profile';
  return 'unresolved';
}

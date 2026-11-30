import type { Expression, ExpressionScalar } from '../../contracts/expressions.js';

declare const durationBrand: unique symbol;
declare const timeBrand: unique symbol;
declare const semverBrand: unique symbol;
/** Opaque upstream semver.Version. */
export interface HelmSemver {
  readonly [semverBrand]: 'semver';
}
/** Opaque Go duration (nanoseconds when serialized), not a JS number. */
export interface HelmDuration {
  readonly [durationBrand]: 'duration';
}
/** Opaque Go time.Time value. */
export interface HelmTime {
  readonly [timeBrand]: 'time';
}

type Signature<A extends readonly unknown[], R> = { readonly args: A; readonly result: R };

/** Closed, versioned fixed-arity signatures. Other upstream overloads remain unresolved. */
export interface HelmFunctionSignatures {
  eq: Signature<[ExpressionScalar, ExpressionScalar], boolean>;
  not: Signature<[boolean], boolean>;
  and: Signature<[boolean, boolean], boolean>;
  or: Signature<[boolean, boolean], boolean>;
  empty: Signature<[unknown], boolean>;
  upper: Signature<[string], string>;
  lower: Signature<[string], string>;
  trim: Signature<[string], string>;
  trimAll: Signature<[string, string], string>;
  trimPrefix: Signature<[string, string], string>;
  trimSuffix: Signature<[string, string], string>;
  nospace: Signature<[string], string>;
  snakecase: Signature<[string], string>;
  camelcase: Signature<[string], string>;
  kebabcase: Signature<[string], string>;
  contains: Signature<[string, string], boolean>;
  hasPrefix: Signature<[string, string], boolean>;
  hasSuffix: Signature<[string, string], boolean>;
  replace: Signature<[string, string, string], string>;
  quote: Signature<[string], string>;
  squote: Signature<[string], string>;
  splitList: Signature<[string, string], readonly string[]>;
  join: Signature<[string, readonly string[]], string>;
  sortAlpha: Signature<[readonly string[]], readonly string[]>;
  add: Signature<[number, number], number>;
  sub: Signature<[number, number], number>;
  mul: Signature<[number, number], number>;
  div: Signature<[number, number], number>;
  mod: Signature<[number, number], number>;
  addf: Signature<[number, number], number>;
  subf: Signature<[number, number], number>;
  mulf: Signature<[number, number], number>;
  divf: Signature<[number, number], number>;
  ceil: Signature<[number], number>;
  floor: Signature<[number], number>;
  max: Signature<[number, number], number>;
  min: Signature<[number, number], number>;
  semverCompare: Signature<[string, string], boolean>;
  mustRegexMatch: Signature<[string, string], boolean>;
  mustRegexFind: Signature<[string, string], string>;
  mustRegexReplaceAll: Signature<[string, string, string], string>;
  mustRegexReplaceAllLiteral: Signature<[string, string, string], string>;
  b64enc: Signature<[string], string>;
  b64dec: Signature<[string], string>;
  b32enc: Signature<[string], string>;
  b32dec: Signature<[string], string>;
  sha1sum: Signature<[string], string>;
  sha256sum: Signature<[string], string>;
  adler32sum: Signature<[string], string>;
  toString: Signature<[unknown], string>;
  mustToJson: Signature<[unknown], string>;
  mustToYaml: Signature<[unknown], string>;
  mustToToml: Signature<[Readonly<Record<string, unknown>>], string>;
  toYamlPretty: Signature<[unknown], string>;
  hasKey: Signature<[Readonly<Record<string, unknown>>, string], boolean>;
  len: Signature<[string | readonly unknown[] | Readonly<Record<string, unknown>>], number>;
  required: Signature<[string, unknown], unknown>;
  fail: Signature<[string], never>;
  dateInZone: Signature<[string, number | HelmTime, string], string>;
  abbrev: Signature<[number, string], string>;
  trunc: Signature<[number, string], string>;
  indent: Signature<[number, string], string>;
  nindent: Signature<[number, string], string>;
  wrap: Signature<[number, string], string>;
  abbrevboth: Signature<[number, number, string], string>;
  substr: Signature<[number, number, string], string>;
  wrapWith: Signature<[number, string, string], string>;
  title: Signature<[string], string>;
  untitle: Signature<[string], string>;
  swapcase: Signature<[string], string>;
  initials: Signature<[string], string>;
  sha512sum: Signature<[string], string>;
  regexQuoteMeta: Signature<[string], string>;
  base: Signature<[string], string>;
  dir: Signature<[string], string>;
  clean: Signature<[string], string>;
  ext: Signature<[string], string>;
  osBase: Signature<[string], string>;
  osDir: Signature<[string], string>;
  osClean: Signature<[string], string>;
  osExt: Signature<[string], string>;
  html: Signature<[string], string>;
  js: Signature<[string], string>;
  urlquery: Signature<[string], string>;
  trimall: Signature<[string, string], string>;
  plural: Signature<[string, string, number], string>;
  split: Signature<[string, string], Readonly<Record<string, string>>>;
  splitn: Signature<[string, number, string], Readonly<Record<string, string>>>;
  toStrings: Signature<[readonly unknown[]], readonly string[]>;
  atoi: Signature<[string], number>;
  toDecimal: Signature<[string], number>;
  int: Signature<[number | string], number>;
  int64: Signature<[number | string], number>;
  float64: Signature<[number | string], number>;
  add1: Signature<[number], number>;
  add1f: Signature<[number], number>;
  biggest: Signature<[number, number], number>;
  maxf: Signature<[number, number], number>;
  minf: Signature<[number, number], number>;
  round: Signature<[number, number], number>;
  lt: Signature<[number, number], boolean>;
  le: Signature<[number, number], boolean>;
  gt: Signature<[number, number], boolean>;
  ge: Signature<[number, number], boolean>;
  ne: Signature<[number, number], boolean>;
  all: Signature<[boolean, boolean], boolean>;
  any: Signature<[boolean, boolean], boolean>;
  default: Signature<[unknown, unknown], unknown>;
  coalesce: Signature<[unknown, unknown], unknown>;
  ternary: Signature<[unknown, unknown, boolean], unknown>;
  deepEqual: Signature<[unknown, unknown], boolean>;
  kindOf: Signature<[unknown], string>;
  typeOf: Signature<[unknown], string>;
  kindIs: Signature<[string, unknown], boolean>;
  typeIs: Signature<[string, unknown], boolean>;
  typeIsLike: Signature<[string, unknown], boolean>;
  regexMatch: Signature<[string, string], boolean>;
  regexFind: Signature<[string, string], string>;
  regexFindAll: Signature<[string, string, number], readonly string[] | null>;
  regexSplit: Signature<[string, string, number], readonly string[] | null>;
  mustRegexFindAll: Signature<[string, string, number], readonly string[] | null>;
  mustRegexSplit: Signature<[string, string, number], readonly string[] | null>;
  regexReplaceAll: Signature<[string, string, string], string>;
  regexReplaceAllLiteral: Signature<[string, string, string], string>;
  toJson: Signature<[unknown], string>;
  toPrettyJson: Signature<[unknown], string>;
  toRawJson: Signature<[unknown], string>;
  mustToPrettyJson: Signature<[unknown], string>;
  mustToRawJson: Signature<[unknown], string>;
  toYaml: Signature<[unknown], string>;
  toToml: Signature<[Readonly<Record<string, unknown>>], string>;
  fromJson: Signature<[string], Readonly<Record<string, unknown>> | null>;
  fromYaml: Signature<[string], Readonly<Record<string, unknown>> | null>;
  fromToml: Signature<[string], Readonly<Record<string, unknown>> | null>;
  urlParse: Signature<[string], Readonly<Record<string, unknown>> | null>;
  fromJsonArray: Signature<[string], readonly unknown[] | null>;
  fromYamlArray: Signature<[string], readonly unknown[] | null>;
  mustFromJson: Signature<[string], unknown>;
  urlJoin: Signature<[Readonly<Record<string, unknown>>], string>;
  isAbs: Signature<[string], boolean>;
  osIsAbs: Signature<[string], boolean>;
  get: Signature<[Readonly<Record<string, unknown>>, string], unknown>;
  mustAppend: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  mustPush: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  append: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  push: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  mustPrepend: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  prepend: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  mustFirst: Signature<[readonly unknown[]], unknown>;
  first: Signature<[readonly unknown[]], unknown>;
  mustLast: Signature<[readonly unknown[]], unknown>;
  last: Signature<[readonly unknown[]], unknown>;
  mustRest: Signature<[readonly unknown[]], readonly unknown[] | null>;
  rest: Signature<[readonly unknown[]], readonly unknown[] | null>;
  mustInitial: Signature<[readonly unknown[]], readonly unknown[] | null>;
  initial: Signature<[readonly unknown[]], readonly unknown[] | null>;
  mustReverse: Signature<[readonly unknown[]], readonly unknown[] | null>;
  reverse: Signature<[readonly unknown[]], readonly unknown[] | null>;
  mustUniq: Signature<[readonly unknown[]], readonly unknown[] | null>;
  uniq: Signature<[readonly unknown[]], readonly unknown[] | null>;
  mustCompact: Signature<[readonly unknown[]], readonly unknown[] | null>;
  compact: Signature<[readonly unknown[]], readonly unknown[] | null>;
  mustWithout: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  without: Signature<[readonly unknown[], unknown], readonly unknown[]>;
  has: Signature<[unknown, readonly unknown[]], boolean>;
  mustHas: Signature<[unknown, readonly unknown[]], boolean>;
  mustSlice: Signature<[readonly unknown[], number, number], readonly unknown[] | null>;
  slice: Signature<[readonly unknown[], number, number], readonly unknown[] | null>;
  concat: Signature<[readonly unknown[], readonly unknown[]], readonly unknown[] | null>;
  chunk: Signature<[number, readonly unknown[]], readonly (readonly unknown[])[]>;
  mustChunk: Signature<[number, readonly unknown[]], readonly (readonly unknown[])[]>;
  deepCopy: Signature<[unknown], unknown>;
  mustDeepCopy: Signature<[unknown], unknown>;
  duration: Signature<[string | number], string>;
  durationRound: Signature<[string | number], string>;
  durationSeconds: Signature<[string | number | HelmDuration], number>;
  durationMilliseconds: Signature<[string | number | HelmDuration], number>;
  durationMicroseconds: Signature<[string | number | HelmDuration], number>;
  durationNanoseconds: Signature<[string | number | HelmDuration], number>;
  durationMinutes: Signature<[string | number | HelmDuration], number>;
  durationHours: Signature<[string | number | HelmDuration], number>;
  durationDays: Signature<[string | number | HelmDuration], number>;
  durationWeeks: Signature<[string | number | HelmDuration], number>;
  mustToDuration: Signature<[string | number], HelmDuration>;
  durationRoundTo: Signature<
    [string | number | HelmDuration, string | number | HelmDuration],
    HelmDuration
  >;
  durationTruncateTo: Signature<
    [string | number | HelmDuration, string | number | HelmDuration],
    HelmDuration
  >;
  mustToDate: Signature<[string, string], HelmTime>;
  mustDateModify: Signature<[string, HelmTime], HelmTime>;
  must_date_modify: Signature<[string, HelmTime], HelmTime>;
  dateModify: Signature<[string, HelmTime], HelmTime>;
  date_modify: Signature<[string, HelmTime], HelmTime>;
  unixEpoch: Signature<[HelmTime], string>;
  date: Signature<[string, HelmTime], string>;
  htmlDate: Signature<[HelmTime], string>;
  htmlDateInZone: Signature<[HelmTime, string], string>;
  hello: Signature<[], string>;
  print: Signature<[unknown], string>;
  println: Signature<[unknown], string>;
  printf: Signature<[string, unknown], string>;
  cat: Signature<[string, string], string>;
  date_in_zone: Signature<[string, number | HelmTime, string], string>;
  toDate: Signature<[string, string], HelmTime>;
  semver: Signature<[string], HelmSemver>;
  repeat: Signature<[number, string], string>;
  until: Signature<[number], readonly number[]>;
  untilStep: Signature<[number, number, number], readonly number[]>;
  seq: Signature<[number, number, number], string>;
  decryptAES: Signature<[string, string], string>;
}

export type FunctionName = keyof HelmFunctionSignatures;
/** eq retains its same-type generic contract through Expression.equal. */
export type PublicFunctionName = Exclude<FunctionName, 'eq'>;
type Args<K extends FunctionName> = HelmFunctionSignatures[K]['args'];
export type FunctionResult<K extends FunctionName> = HelmFunctionSignatures[K]['result'];
type Deferred<A extends readonly unknown[]> = { [I in keyof A]: Expression<A[I]> };
type NumericVariadic =
  'add' | 'addf' | 'mul' | 'mulf' | 'subf' | 'divf' | 'biggest' | 'min' | 'max' | 'minf' | 'maxf';
type BooleanVariadic = 'and' | 'or' | 'all' | 'any';
type StringVariadic = 'cat' | 'quote' | 'squote';
type DataVariadic = 'coalesce' | 'print' | 'println';
export type FunctionArguments<K extends FunctionName> = K extends 'seq'
  ? | readonly [Expression<number>]
    | readonly [Expression<number>, Expression<number>]
    | readonly [Expression<number>, Expression<number>, Expression<number>]
  : K extends 'round'
    ? | readonly [Expression<number>, Expression<number>]
      | readonly [Expression<number>, Expression<number>, Expression<number>]
    : K extends NumericVariadic
      ? readonly [Expression<number>, Expression<number>, ...Expression<number>[]]
      : K extends BooleanVariadic
        ? readonly [Expression<boolean>, Expression<boolean>, ...Expression<boolean>[]]
        : K extends StringVariadic
          ? readonly [Expression<string>, ...Expression<string>[]]
          : K extends DataVariadic
            ? readonly [Expression<unknown>, ...Expression<unknown>[]]
            : Deferred<Args<K>>;
export type FunctionInvocation = {
  [K in PublicFunctionName]: readonly [K, ...FunctionArguments<K>];
}[PublicFunctionName];
export type PipelineInvocation<T> = {
  [K in PipelineName<T>]: readonly [K, ...PipelineArguments<K>];
}[PipelineName<T>];
type Prefix<K extends FunctionName> = Args<K> extends [...infer A, unknown] ? A : never;
type Last<K extends FunctionName> = Args<K> extends [...unknown[], infer V] ? V : never;
export type PipelineArguments<K extends FunctionName> = Deferred<Prefix<K>>;
export type PipelineName<T> = {
  [K in PublicFunctionName]: K extends 'seq'
    ? never
    : Args<K> extends []
      ? never
      : [T] extends [Last<K>]
        ? K
        : never;
}[PublicFunctionName];

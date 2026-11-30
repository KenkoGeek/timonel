import { parse } from 'semver';
import { types } from 'node:util';
import { snapshotValues, type ChartValues } from './chart-values.js';
import { TimonelError } from './diagnostics.js';
import { ImportedChart } from '../importer/imported-chart.js';
import { ValueSchema } from '../type-system/schema.js';
import { validateValues } from '../type-system/validate.js';
import type { ValuesValidationReport } from '../type-system/validation-model.js';
import { readHelperDefinition, type HelperDefinition } from './template.js';
import { snapshotPackaging, type ChartPackaging, type ChartPackagingOptions } from './packaging.js';

/** Authoring role; Helm represents umbrella charts as applications. */
export type ChartKind = 'application' | 'library' | 'umbrella';

/** Contact information emitted in Chart.yaml. */
export interface ChartMaintainer {
  /** Maintainer or organization name. */
  readonly name: string;
  /** Optional contact address. */
  readonly email?: string;
  /** Optional maintainer URL. */
  readonly url?: string;
}

/** Stable Helm chart v2 metadata, independent of the Helm executable major. */
export interface ChartMetadata {
  /** Chart name, using the portable lowercase Helm naming convention. */
  readonly name: string;
  /** Exact canonical semantic version, including optional prerelease/build identifiers. */
  readonly version: string;
  /** Application version; this is not required to be SemVer. */
  readonly appVersion?: string;
  /** Short chart description. */
  readonly description?: string;
  /** Project homepage. */
  readonly home?: string;
  /** Source repository URLs. */
  readonly sources?: readonly string[];
  /** Search keywords. */
  readonly keywords?: readonly string[];
  /** Chart maintainers. */
  readonly maintainers?: readonly ChartMaintainer[];
  /** Icon URL. */
  readonly icon?: string;
  /** Kubernetes version constraint, interpreted by Helm itself. */
  readonly kubeVersion?: string;
  /** Helm chart deprecation marker. */
  readonly deprecated?: boolean;
  /** Additional string metadata, not interpreted by Helm. */
  readonly annotations?: Readonly<Record<string, string>>;
  /** Chart-level condition metadata. */
  readonly condition?: string;
  /** Chart-level tags metadata (distinct from dependency tags). */
  readonly tags?: string;
}

/** Helm import-values entry: an exports key or a child-to-parent table mapping. */
export type ImportValue =
  | string
  | Readonly<{
      /** Dot-separated child values table. */
      child: string;
      /** Parent values table; "." denotes the root. */
      parent: string;
    }>;

/** An explicitly vendored native child chart and its Helm dependency options. */
export interface NativeDependency {
  /** Child definition; name and version come from its own metadata. */
  readonly chart: ChartDefinition;
  /** Optional alternate chart name, unique within the parent. */
  readonly alias?: string;
  /** Ordered condition paths; Helm uses the first existing boolean. */
  readonly conditions?: readonly string[];
  /** Root values.tags groups evaluated by Helm. */
  readonly tags?: readonly string[];
  /** Child export keys or explicit child/parent import mappings. */
  readonly importValues?: readonly ImportValue[];
}

/** A verified opaque imported chart with the same Helm dependency controls. */
export interface ImportedDependency extends Omit<NativeDependency, 'chart'> {
  /** Acquired and locked chart; not an unresolved URL or arbitrary archive. */
  readonly chart: ImportedChart;
}

/** Ordered native or verified external dependency. */
export type ChartDependency = NativeDependency | ImportedDependency;

/** Native chart input with static data and explicitly owned child definitions. */
export interface ChartOptions {
  /** Authoring role, not an arbitrary Helm apiVersion/type field. */
  readonly kind: ChartKind;
  /** Chart.yaml metadata. */
  readonly metadata: ChartMetadata;
  /** Default values, including optional global and tags mappings. */
  readonly values?: ChartValues;
  /** Optional complete admitted schema, validated and packaged for Helm runtime enforcement. */
  readonly valuesSchema?: ValueSchema;
  /** Native and verified external dependencies in Helm evaluation order. */
  readonly dependencies?: readonly ChartDependency[];
  /** Explicit named helper definitions owned by this chart. */
  readonly helpers?: readonly HelperDefinition[];
  /** Explicit native chart packaging configuration. */
  readonly packaging?: ChartPackagingOptions;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

// Chart configuration is plain data. Never evaluate accessors or accept
// inherited fields as validated authoring input.
function checkRecord(value: unknown): void {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) invalid();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
      invalid();
  }
}

function copyArray<T, R>(
  input: readonly T[] | undefined,
  transform: (item: T) => R,
): readonly R[] | undefined {
  if (input === undefined) return undefined;
  if (
    !Array.isArray(input) ||
    types.isProxy(input) ||
    Object.getPrototypeOf(input) !== Array.prototype
  )
    invalid();
  if (Reflect.ownKeys(input).length !== input.length + 1) invalid();
  const output: R[] = [];
  for (let index = 0; index < input.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    const item: T | undefined = input[index];
    if (item === undefined) invalid();
    output.push(transform(item));
  }
  return Object.freeze(output);
}

function checkName(name: unknown): void {
  if (typeof name !== 'string' || name.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    invalid();
  }
}

function checkVersion(value: string): void {
  const parsed = typeof value === 'string' ? parse(value) : null;
  if (
    !parsed ||
    value !== parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '')
  ) {
    invalid();
  }
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function checkText(value: unknown): void {
  if (
    typeof value !== 'string' ||
    hasControlCharacters(value) ||
    Buffer.from(value, 'utf8').toString('utf8') !== value
  )
    invalid();
}

// Helm's Dependency.Validate maps Unicode whitespace to ASCII space and
// drops non-printing runes. Reject such changes rather than hash a
// different dependency declaration from the one Helm will consume.
function checkDependencyText(value: string): void {
  checkText(value);
  if ([...value].some((char) => char !== ' ' && !/^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u.test(char)))
    invalid();
}

function checkPath(path: unknown, root = false): void {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) invalid();
  checkDependencyText(path);
  if (root && path === '.') return;
  if (
    path.split('.').some((part) => !part.length || /[\s,]/.test(part) || hasControlCharacters(part))
  )
    invalid();
}

function copyStrings(
  input: readonly string[] | undefined,
  check: (value: string) => void = checkText,
): readonly string[] | undefined {
  return copyArray(input, (value) => {
    check(value);
    return value;
  });
}

function metadataSnapshot(input: ChartMetadata): ChartMetadata {
  checkRecord(input);
  if (!Object.hasOwn(input, 'name') || !Object.hasOwn(input, 'version')) invalid();
  const {
    name,
    version,
    appVersion,
    description,
    home,
    icon,
    kubeVersion,
    condition,
    tags,
    deprecated,
  } = input;
  checkName(name);
  checkVersion(version);
  for (const value of [appVersion, description, home, icon, kubeVersion, condition, tags]) {
    if (value !== undefined) checkText(value);
  }
  if (deprecated !== undefined && typeof deprecated !== 'boolean') invalid();
  const sources = copyStrings(input.sources);
  const keywords = copyStrings(input.keywords);
  const maintainers = copyArray(input.maintainers, (entry) => {
    checkRecord(entry);
    if (!Object.hasOwn(entry, 'name')) invalid();
    checkText(entry.name);
    if (!entry.name) invalid();
    if (entry.email !== undefined) checkText(entry.email);
    if (entry.url !== undefined) checkText(entry.url);
    return Object.freeze({
      name: entry.name,
      ...(entry.email === undefined ? {} : { email: entry.email }),
      ...(entry.url === undefined ? {} : { url: entry.url }),
    });
  });
  if (input.annotations !== undefined) checkRecord(input.annotations);
  const annotations =
    input.annotations === undefined
      ? undefined
      : Object.freeze(
          Object.fromEntries(
            Object.entries(input.annotations).map(([key, value]) => {
              checkText(key);
              checkText(value);
              return [key, value];
            }),
          ),
        );
  return Object.freeze({
    name,
    version,
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(description === undefined ? {} : { description }),
    ...(home === undefined ? {} : { home }),
    ...(icon === undefined ? {} : { icon }),
    ...(kubeVersion === undefined ? {} : { kubeVersion }),
    ...(condition === undefined ? {} : { condition }),
    ...(tags === undefined ? {} : { tags }),
    ...(deprecated === undefined ? {} : { deprecated }),
    ...(sources === undefined ? {} : { sources }),
    ...(keywords === undefined ? {} : { keywords }),
    ...(maintainers === undefined ? {} : { maintainers: Object.freeze(maintainers) }),
    ...(annotations === undefined ? {} : { annotations }),
  });
}

function dependencySnapshot(input: ChartDependency): ChartDependency {
  checkRecord(input);
  if (
    !Object.hasOwn(input, 'chart') ||
    (!ChartDefinition.is(input.chart) && !ImportedChart.is(input.chart))
  )
    return invalid();
  if (
    Reflect.ownKeys(input).some(
      (key) => !['chart', 'alias', 'conditions', 'tags', 'importValues'].includes(String(key)),
    )
  )
    invalid();
  if (input.alias !== undefined) checkName(input.alias);
  const conditions = copyStrings(input.conditions, (path) => checkPath(path));
  const tags = copyStrings(input.tags, (tag) => {
    checkDependencyText(tag);
    if (!tag.length || tag.length > 1024) invalid();
  });
  const importValues = copyArray(input.importValues, (entry) => {
    if (typeof entry === 'string') {
      checkPath(entry);
      return entry;
    }
    checkRecord(entry);
    if (!Object.hasOwn(entry, 'child') || !Object.hasOwn(entry, 'parent')) invalid();
    checkPath(entry.child);
    checkPath(entry.parent, true);
    return Object.freeze({ child: entry.child, parent: entry.parent });
  });
  const options = {
    ...(input.alias === undefined ? {} : { alias: input.alias }),
    ...(conditions === undefined ? {} : { conditions }),
    ...(tags === undefined ? {} : { tags }),
    ...(importValues === undefined ? {} : { importValues: Object.freeze(importValues) }),
  };
  return ChartDefinition.is(input.chart)
    ? Object.freeze({ chart: input.chart, ...options })
    : Object.freeze({ chart: input.chart, ...options });
}

/**
 * Immutable, native chart definition with explicit ownership of its dependencies.
 *
 * @remarks
 * This contract does not render resources or evaluate deployment-time conditions.
 * Helm is the authority for coalescing values and enabling dependencies.
 */
export class ChartDefinition {
  readonly #validated = true;
  /** Native authoring role. */
  readonly kind: ChartKind;
  /** Validated metadata snapshot. */
  readonly metadata: ChartMetadata;
  /** Deeply frozen defaults. */
  readonly values: ChartValues;
  /** Explicit compile-time values contract, when supplied by the author. */
  readonly valuesSchema: ValueSchema | undefined;
  /** Ordered native and imported dependencies. */
  readonly dependencies: readonly ChartDependency[];
  /** Immutable helper declarations owned by this chart. */
  readonly helpers: readonly HelperDefinition[];
  /** Immutable admitted packaging configuration. */
  readonly packaging: ChartPackaging;

  /**
   * Distinguish constructed, validated chart definitions from structural lookalikes.
   *
   * @param value - Candidate chart definition.
   * @returns True only for instances carrying the private construction brand.
   */
  static is(value: unknown): value is ChartDefinition {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }

  /**
   * Validate authored values against the explicit compile-time schema.
   * @param values - Values to validate, defaults when omitted.
   * @returns Diagnostic report including schema provenance.
   * @throws TimonelError if no values schema was declared.
   * @remarks No Helm default coalescing or template evaluation.
   */
  validate(values: ChartValues = this.values): Promise<ValuesValidationReport> {
    if (this.valuesSchema === undefined) throw new TimonelError('VALUE_SCHEMA_UNKNOWN');
    return validateValues(this.valuesSchema, values);
  }

  /**
   * @param options - Chart role, metadata, default values and dependencies.
   * @throws TimonelError for invalid metadata or duplicate dependency identity.
   */
  constructor(options: ChartOptions) {
    checkRecord(options);
    if (!Object.hasOwn(options, 'kind') || !Object.hasOwn(options, 'metadata')) invalid();
    if (options.kind !== 'application' && options.kind !== 'library' && options.kind !== 'umbrella')
      invalid();
    this.kind = options.kind;
    this.metadata = metadataSnapshot(options.metadata);
    this.values = snapshotValues(options.values === undefined ? {} : options.values);
    const schema = Object.hasOwn(options, 'valuesSchema') ? options.valuesSchema : undefined;
    if (schema !== undefined && (!ValueSchema.is(schema) || schema.provenance.kind === 'missing'))
      throw new TimonelError('VALUE_SCHEMA_INVALID');
    this.valuesSchema = schema;
    this.packaging = snapshotPackaging(
      Object.hasOwn(options, 'packaging') ? options.packaging : undefined,
      this.kind === 'library',
    );
    const helperNames = new Set<string>();
    this.helpers =
      copyArray(Object.hasOwn(options, 'helpers') ? options.helpers : undefined, (definition) => {
        const helper = readHelperDefinition(definition);
        if (helperNames.has(helper.name)) invalid();
        helperNames.add(helper.name);
        return definition;
      }) ?? Object.freeze([]);
    const dependencies: ChartDependency[] = [];
    const names = new Set<string>();
    const children = new Map<string, ChartDefinition | ImportedChart>();
    for (const dependency of copyArray(options.dependencies, dependencySnapshot) ?? []) {
      const name = ChartDefinition.is(dependency.chart)
        ? dependency.chart.metadata.name
        : dependency.chart.source.name;
      const identity = dependency.alias ?? name;
      if (names.has(identity) || (children.has(name) && children.get(name) !== dependency.chart))
        invalid();
      names.add(identity);
      children.set(name, dependency.chart);
      dependencies.push(dependency);
    }
    this.dependencies = Object.freeze(dependencies);
    Object.freeze(this);
  }
}

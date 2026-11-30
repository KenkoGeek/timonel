import { types } from 'node:util';
import { TimonelError } from './diagnostics.js';
import { canonicalJson, type CanonicalValue } from '../compiler/digest.js';
import { projectPathSegments } from '../compiler/filesystem.js';

interface SchemaCommon {
  readonly description?: string;
  readonly nullable?: boolean;
}

/** Restricted structural OpenAPI schema. No arbitrary JSON, defaults, refs or CEL. */
export type StaticCrdSchema = SchemaCommon &
  (
    | {
        readonly type: 'object';
        readonly properties: Readonly<Record<string, StaticCrdSchema>>;
        readonly required?: readonly string[];
      }
    | {
        readonly type: 'array';
        readonly items: StaticCrdSchema;
        readonly minItems?: number;
        readonly maxItems?: number;
      }
    | { readonly type: 'string'; readonly minLength?: number; readonly maxLength?: number }
    | { readonly type: 'integer' | 'number'; readonly minimum?: number; readonly maximum?: number }
    | { readonly type: 'boolean' }
  );

/** One explicitly served/storage version of a static CRD. */
export interface StaticCrdVersion {
  readonly name: string;
  readonly served: boolean;
  readonly storage: boolean;
  readonly schema: Extract<StaticCrdSchema, { readonly type: 'object' }>;
  /** Enable the status endpoint; requires an explicitly typed status object. */
  readonly status?: boolean;
}

/** Restricted Kubernetes apiextensions.k8s.io/v1 definition. Conversion is None. */
export interface StaticCrdOptions {
  readonly group: string;
  readonly names: { readonly plural: string; readonly singular: string; readonly kind: string };
  readonly scope: 'Namespaced' | 'Cluster';
  readonly versions: readonly [StaticCrdVersion, ...StaticCrdVersion[]];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function record(value: unknown, allowed?: readonly string[]): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.length > 10000) invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || (allowed !== undefined && !allowed.includes(key))) invalid();
    const slot = Object.getOwnPropertyDescriptor(value, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    result[key] = slot.value;
  }
  return result;
}

function array<T>(value: unknown, max: number, visit: (item: unknown) => T): T[] {
  if (
    !Array.isArray(value) ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > max ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    invalid();
  const items: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const slot = Object.getOwnPropertyDescriptor(value, String(i));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    items.push(visit(slot.value));
  }
  return items;
}

function text(value: unknown, max: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    Buffer.byteLength(value, 'utf8') > max ||
    value.includes('\0') ||
    Buffer.from(value, 'utf8').toString('utf8') !== value
  )
    invalid();
  return value;
}
function label(value: unknown): string {
  const name = text(value, 63);
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$|^[a-z]$/.test(name)) invalid();
  return name;
}
function groupName(value: unknown): string {
  const group = text(value, 253);
  const parts = group.split('.');
  if (
    parts.length < 2 ||
    group === 'k8s.io' ||
    group === 'kubernetes.io' ||
    group.endsWith('.k8s.io') ||
    group.endsWith('.kubernetes.io')
  )
    invalid();
  for (const part of parts) label(part);
  return group;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}

type SchemaDocument = { [key: string]: CanonicalValue };
type Budget = { nodes: number; bytes: number };

function charge(budget: Budget, size: number): void {
  budget.bytes += size;
  if (budget.bytes > 1024 * 1024) throw new TimonelError('CHART_ARCHIVE_LIMIT');
}
function limits(
  data: Record<string, unknown>,
  out: SchemaDocument,
  low: string,
  high: string,
  integer: boolean,
  nonnegative: boolean,
): void {
  for (const key of [low, high]) {
    if (!Object.hasOwn(data, key)) continue;
    const n = data[key];
    if (
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
      (integer && !Number.isSafeInteger(n)) ||
      (nonnegative && n < 0)
    )
      invalid();
    out[key] = n;
  }
  const a = out[low],
    b = out[high];
  if (typeof a === 'number' && typeof b === 'number' && a > b) invalid();
}

function schema(value: unknown, budget: Budget, depth: number): SchemaDocument {
  if (++budget.nodes > 10000 || depth > 48) throw new TimonelError('CHART_ARCHIVE_LIMIT');
  const data = record(value);
  const type = data.type;
  const common = ['type', 'description', 'nullable'];
  let fields: readonly string[];
  switch (type) {
    case 'object':
      fields = ['properties', 'required'];
      break;
    case 'array':
      fields = ['items', 'minItems', 'maxItems'];
      break;
    case 'string':
      fields = ['minLength', 'maxLength'];
      break;
    case 'integer':
    case 'number':
      fields = ['minimum', 'maximum'];
      break;
    case 'boolean':
      fields = [];
      break;
    default:
      return invalid();
  }
  if (Object.keys(data).some((key) => !common.includes(key) && !fields.includes(key))) invalid();
  const out: SchemaDocument = { type };
  charge(budget, 32);
  if (Object.hasOwn(data, 'description')) {
    const description = text(data.description, 8192);
    charge(budget, Buffer.byteLength(description, 'utf8'));
    out.description = description;
  }
  if (Object.hasOwn(data, 'nullable')) out.nullable = bool(data.nullable);
  if (type === 'object') {
    const properties = record(data.properties);
    const pairs: ObjectEntry[] = [];
    for (const [key, child] of Object.entries(properties)) {
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) || key.length > 253) invalid();
      charge(budget, key.length);
      if (depth === 0 && ['apiVersion', 'kind', 'metadata'].includes(key)) invalid();
      pairs.push([key, schema(child, budget, depth + 1)]);
    }
    out.properties = Object.fromEntries(pairs);
    if (Object.hasOwn(data, 'required')) {
      const required = array(data.required, 10000, (item) => text(item, 253));
      if (
        new Set(required).size !== required.length ||
        required.some((key) => !Object.hasOwn(properties, key))
      )
        invalid();
      for (const key of required) charge(budget, key.length);
      out.required = required.sort();
    }
  } else if (type === 'array') {
    out.items = schema(data.items, budget, depth + 1);
    limits(data, out, 'minItems', 'maxItems', true, true);
  } else if (type === 'string') {
    limits(data, out, 'minLength', 'maxLength', true, true);
  } else if (type === 'integer' || type === 'number') {
    limits(data, out, 'minimum', 'maximum', type === 'integer', false);
  }
  return out;
}
type ObjectEntry = [string, CanonicalValue];

const documents = new WeakMap<StaticCrd, string>();

/** Immutable, branded CRD declaration with compiler-owned static YAML bytes. */
export class StaticCrd {
  readonly #validated = true;
  readonly name: string;

  /** Identify an original compiler-admitted CRD, not a structural lookalike. */
  static is(value: unknown): value is StaticCrd {
    return (
      typeof value === 'object' &&
      value !== null &&
      !types.isProxy(value) &&
      #validated in value &&
      value.#validated &&
      Object.getPrototypeOf(value) === StaticCrd.prototype
    );
  }

  constructor(options: StaticCrdOptions) {
    const data = record(options, ['group', 'names', 'scope', 'versions']);
    const group = groupName(data.group);
    const names = record(data.names, ['plural', 'singular', 'kind']);
    const plural = label(names.plural),
      singular = label(names.singular);
    const kind = text(names.kind, 63);
    if (!/^[A-Z][A-Za-z0-9]*$/.test(kind) || kind.endsWith('List')) invalid();
    if (data.scope !== 'Namespaced' && data.scope !== 'Cluster') invalid();
    this.name = plural + '.' + group;
    if (this.name.length > 250) invalid();
    projectPathSegments('crds/' + this.name + '.yaml');
    const budget: Budget = { nodes: 0, bytes: 0 };
    const namesSeen = new Set<string>();
    let storage = 0;
    const versions = array(data.versions, 32, (item) => {
      const v = record(item, ['name', 'served', 'storage', 'schema', 'status']);
      const name = text(v.name, 63);
      if (!/^v[1-9][0-9]*(?:(?:alpha|beta)[1-9][0-9]*)?$/.test(name) || namesSeen.has(name))
        invalid();
      namesSeen.add(name);
      const served = bool(v.served),
        stored = bool(v.storage);
      if (stored) {
        if (!served) invalid();
        storage++;
      }
      const openAPIV3Schema = schema(v.schema, budget, 0);
      if (openAPIV3Schema.type !== 'object' || openAPIV3Schema.nullable === true) invalid();
      const properties = record(openAPIV3Schema.properties);
      const status = Object.hasOwn(v, 'status') ? bool(v.status) : false;
      if (
        status &&
        (properties.status === undefined || record(properties.status).type !== 'object')
      )
        invalid();
      return {
        name,
        served,
        storage: stored,
        schema: { openAPIV3Schema },
        ...(status ? { subresources: { status: {} } } : {}),
      };
    });
    if (storage !== 1 || versions.length === 0) invalid();
    // JSON is valid YAML. Canonical serialization cannot execute Go templates.
    const content =
      canonicalJson({
        apiVersion: 'apiextensions.k8s.io/v1',
        kind: 'CustomResourceDefinition',
        metadata: { name: this.name },
        spec: {
          group,
          names: { plural, singular, kind },
          scope: data.scope,
          conversion: { strategy: 'None' },
          versions,
        },
      }) + '\n';
    if (Buffer.byteLength(content, 'utf8') > 1024 * 1024)
      throw new TimonelError('CHART_ARCHIVE_LIMIT');
    documents.set(this, content);
    Object.freeze(this);
  }
}

/** @internal Read only original, admitted compiler-owned definitions. */
export function readStaticCrd(value: unknown): { readonly name: string; readonly content: string } {
  if (!StaticCrd.is(value)) invalid();
  const content = documents.get(value);
  if (content === undefined) invalid();
  return Object.freeze({ name: value.name, content });
}

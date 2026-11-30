import { canonicalJson, sha256, type ContentDigest } from '../compiler/digest.js';
import { readChartArchive } from '../importer/archive.js';
import { TimonelError } from '../contracts/diagnostics.js';
import {
  invalidSchema,
  localPointer,
  MAX_SCHEMA_DEPTH,
  MAX_SCHEMA_NODES,
  pointerToken,
  readSchemaDocument,
  schemaRecord,
} from './schema-document.js';
import type {
  SchemaConstraints,
  SchemaData,
  SchemaNode,
  SchemaProperty,
  SchemaProvenance,
  SchemaType,
  UnknownReason,
  UnknownRegion,
} from './schema-model.js';

const allowedTypes = new Set<string>([
  'null',
  'boolean',
  'string',
  'integer',
  'number',
  'object',
  'array',
]);
const annotations = new Set([
  'title',
  'description',
  'default',
  'examples',
  '$comment',
  'readOnly',
  'writeOnly',
]);
const constraints = new Set([
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
]);
const structural = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'definitions',
  '$defs',
  '$schema',
  '$ref',
  'anyOf',
  'oneOf',
  'allOf',
]);
const draft7 = new Set([
  'http://json-schema.org/draft-07/schema#',
  'https://json-schema.org/draft-07/schema#',
  'http://json-schema.org/draft-07/schema',
  'https://json-schema.org/draft-07/schema',
]);

function schemaType(value: SchemaData): value is SchemaType {
  return typeof value === 'string' && allowedTypes.has(value);
}

function readConstraints(node: { readonly [key: string]: SchemaData }): SchemaConstraints {
  // Validate the shape of retained constraints; evaluation is T025.
  const result: Record<string, SchemaData> = {};
  for (const key of constraints) {
    const value = node[key];
    if (value === undefined) continue;
    if (key === 'enum') {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        new Set(value.map((item) => canonicalJson(item))).size !== value.length
      )
        invalidSchema();
    } else if (key === 'const') {
      // Every admitted JSON value is valid as a const constraint.
    } else if (key === 'pattern') {
      if (typeof value !== 'string' || value.length > 4096) invalidSchema();
      try {
        new RegExp(value, 'u');
      } catch {
        invalidSchema();
      }
    } else if (key === 'uniqueItems') {
      if (typeof value !== 'boolean') invalidSchema();
    } else if (
      typeof value !== 'number' ||
      ((key.startsWith('min') || key.startsWith('max')) &&
        !['minimum', 'maximum'].includes(key) &&
        (!Number.isSafeInteger(value) || value < 0)) ||
      (key === 'multipleOf' && value <= 0)
    )
      invalidSchema();
    result[key] = value;
  }
  return Object.freeze(result);
}

class Reader {
  readonly regions: UnknownRegion[] = [];
  readonly #root: SchemaData;
  readonly #active = new Set<string>();
  #visits = 0;

  constructor(root: SchemaData) {
    this.#root = root;
  }

  unknown(pointer: string, reason: UnknownReason): SchemaNode {
    const region = Object.freeze({ pointer, reason });
    this.regions.push(region);
    return Object.freeze({ kind: 'unknown', region });
  }

  read(value: SchemaData, pointer: string, depth: number): SchemaNode {
    if (++this.#visits > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH)
      throw new TimonelError('VALUE_SCHEMA_LIMIT');
    if (this.#active.has(pointer)) return this.unknown(pointer, 'recursive-reference');
    this.#active.add(pointer);
    try {
      return this.#node(value, pointer, depth);
    } finally {
      this.#active.delete(pointer);
    }
  }

  #node(value: SchemaData, pointer: string, depth: number): SchemaNode {
    if (value === true) return this.unknown(pointer, 'unconstrained');
    if (value === false) return Object.freeze({ kind: 'never', pointer });
    if (!schemaRecord(value)) invalidSchema();
    if (
      value.$schema !== undefined &&
      (typeof value.$schema !== 'string' || !draft7.has(value.$schema))
    )
      return this.unknown(pointer, 'unsupported-dialect');
    // Resource identifiers change the base URI. This reader never guesses
    // their resolution semantics, even for apparent fragment-only references.
    if (Object.hasOwn(value, '$id') || Object.hasOwn(value, 'id'))
      return this.unknown(pointer, 'unsupported-reference');
    if (value.$ref !== undefined) {
      if (typeof value.$ref !== 'string') invalidSchema();
      if (!value.$ref.startsWith('#')) return this.unknown(pointer, 'external-reference');
      // Draft 7 ignores reference siblings; later dialects do not. Reject
      // assertion siblings rather than silently discard their constraints.
      if (
        Object.keys(value).some(
          (key) =>
            !['$ref', '$schema', 'definitions', '$defs'].includes(key) && !annotations.has(key),
        )
      )
        return this.unknown(pointer, 'unsupported-keyword');
      const target = localPointer(this.#root, value.$ref);
      if (!target) return this.unknown(pointer, 'unresolved-reference');
      if (this.#active.has(target.pointer)) return this.unknown(pointer, 'recursive-reference');
      return this.read(target.value, target.pointer, depth + 1);
    }
    if (
      Object.keys(value).some(
        (key) => !annotations.has(key) && !constraints.has(key) && !structural.has(key),
      )
    )
      return this.unknown(pointer, 'unsupported-keyword');
    const unions = (['anyOf', 'oneOf', 'allOf'] as const).filter((key) =>
      Object.hasOwn(value, key),
    );
    if (unions.length) {
      const mode = unions[0];
      if (
        !mode ||
        unions.length !== 1 ||
        Object.keys(value).some(
          (key) =>
            key !== mode &&
            !annotations.has(key) &&
            !['$schema', 'definitions', '$defs'].includes(key),
        )
      )
        return this.unknown(pointer, 'unsupported-keyword');
      const branches = value[mode];
      if (!Array.isArray(branches) || !branches.length) invalidSchema();
      return Object.freeze({
        kind: 'union',
        pointer,
        mode,
        branches: Object.freeze(
          branches.map((branch, index) =>
            this.read(branch, pointer + '/' + mode + '/' + index, depth + 1),
          ),
        ),
      });
    }
    const type = value.type;
    if (type === undefined) {
      const unrestricted = Object.keys(value).every(
        (key) => annotations.has(key) || ['$schema', 'definitions', '$defs'].includes(key),
      );
      return this.unknown(pointer, unrestricted ? 'unconstrained' : 'untyped-region');
    }
    const types = Array.isArray(type) ? type : [type];
    if (types.length === 0 || !types.every(schemaType) || new Set(types).size !== types.length)
      invalidSchema();
    const properties: SchemaProperty[] = [];
    let additionalProperties: false | SchemaNode = false;
    if (types.includes('object')) {
      const declared = value.properties === undefined ? Object.freeze({}) : value.properties;
      if (!schemaRecord(declared)) invalidSchema();
      const required = value.required === undefined ? [] : value.required;
      if (
        !Array.isArray(required) ||
        !required.every((item) => typeof item === 'string') ||
        new Set(required).size !== required.length
      )
        invalidSchema();
      if (required.some((name) => !Object.hasOwn(declared, name)))
        return this.unknown(pointer, 'untyped-region');
      const mandatory = new Set(required);
      for (const name of Object.keys(declared).sort()) {
        const child = declared[name];
        if (child === undefined) invalidSchema();
        properties.push(
          Object.freeze({
            name,
            required: mandatory.has(name),
            schema: this.read(child, pointer + '/properties/' + pointerToken(name), depth + 1),
          }),
        );
      }
      const extra = value.additionalProperties;
      if (extra !== false)
        additionalProperties =
          extra === undefined
            ? this.unknown(pointer + '/additionalProperties', 'unconstrained')
            : this.read(extra, pointer + '/additionalProperties', depth + 1);
    }
    let items: SchemaNode | undefined;
    if (types.includes('array')) {
      if (Array.isArray(value.items)) return this.unknown(pointer, 'unsupported-keyword');
      items =
        value.items === undefined
          ? this.unknown(pointer + '/items', 'unconstrained')
          : this.read(value.items, pointer + '/items', depth + 1);
    }
    return Object.freeze({
      kind: 'typed',
      pointer,
      types: Object.freeze([...types]),
      properties: Object.freeze(properties),
      additionalProperties,
      ...(items === undefined ? {} : { items }),
      constraints: readConstraints(value),
    });
  }
}

/**
 * Immutable coverage analysis for an imported values.schema.json document.
 * @remarks This is a reader, not a runtime validator. No unknown region grants
 * permission to configure arbitrary values. External refs are never loaded.
 */
const schemaToken = Symbol('value-schema');
const sourceDocuments = new WeakMap<ValueSchema, string>();

/** @internal Original immutable native schema document, not a derived authoring contract. */
export function readNativeSchemaDocument(schema: ValueSchema): string {
  const text = sourceDocuments.get(schema);
  if (
    text === undefined ||
    schema.unknownRegions.length !== 0 ||
    schema.provenance.supplemental !== undefined ||
    sha256(text) !== schema.provenance.digest
  )
    throw new TimonelError('CHART_NATIVE_VALUES_BLOCKED');
  return text;
}

/** @internal Trusted normalized IR composition boundary. Not a package export. */
export let deriveValueSchema: (
  provenance: SchemaProvenance,
  root: SchemaNode,
  regions: readonly UnknownRegion[],
) => ValueSchema;

export class ValueSchema {
  readonly #validated = true;
  /** Original schema provenance and exact source digest. */
  readonly provenance: SchemaProvenance;
  /** Supported schema nodes and explicit unknown regions. */
  readonly root: SchemaNode;
  /** Coverage diagnostics, sorted by traversal order. */
  readonly unknownRegions: readonly UnknownRegion[];

  private constructor(
    token: typeof schemaToken,
    provenance: SchemaProvenance,
    root: SchemaNode,
    regions: readonly UnknownRegion[],
  ) {
    if (token !== schemaToken) invalidSchema();
    this.provenance = Object.freeze(provenance);
    this.root = root;
    this.unknownRegions = Object.freeze([...regions]);
    Object.freeze(this);
  }

  static {
    deriveValueSchema = (provenance, root, regions) =>
      new ValueSchema(schemaToken, provenance, root, regions);
  }

  /** Check the private brand of an admitted schema coverage result. */
  static is(value: unknown): value is ValueSchema {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }

  /**
   * Read the root values schema from an admitted, digest-pinned chart archive.
   * @param archive - Original gzip-compressed chart bytes.
   * @param digest - Expected SHA-256 archive pin, for example from a verified cache lock.
   * @returns Schema coverage, including an explicit missing-schema result.
   * @remarks Reuses bounded archive admission. No network, extraction,
   * template evaluation, or dependency resolution. Does not authenticate OCI
   * manifests or substitute for ChartLock verification.
   */
  static async fromArchive(archive: Uint8Array, digest: ContentDigest): Promise<ValueSchema> {
    const chart = await readChartArchive(archive, digest);
    return ValueSchema.read(chart.files.find((file) => file.path === 'values.schema.json')?.read());
  }

  /** True only when all reachable schema regions are supported by this reader. */
  get complete(): boolean {
    return this.unknownRegions.length === 0;
  }

  /**
   * Read a Draft 7 JSON Schema from exact UTF-8 bytes, or report a missing schema.
   * @param bytes - Original schema document; undefined represents absence.
   * @throws TimonelError for malformed JSON, invalid supported keyword shapes or admission limits.
   */
  static read(bytes?: Uint8Array): ValueSchema {
    if (bytes === undefined) {
      const region = Object.freeze({ pointer: '', reason: 'missing-schema' } as const);
      return new ValueSchema(
        schemaToken,
        { kind: 'missing' },
        Object.freeze({ kind: 'unknown', region }),
        [region],
      );
    }
    const { text, data } = readSchemaDocument(bytes);
    const reader = new Reader(data);
    const root = reader.read(data, '', 0);
    const schema = new ValueSchema(
      schemaToken,
      { kind: 'schema', digest: sha256(text) },
      root,
      reader.regions,
    );
    sourceDocuments.set(schema, text);
    return schema;
  }
}

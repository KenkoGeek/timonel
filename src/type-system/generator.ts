import { canonicalJson, sha256, type ContentDigest } from '../compiler/digest.js';
import { TimonelError } from '../contracts/diagnostics.js';
import type { SchemaData, SchemaNode, SchemaType, UnknownRegion } from './schema-model.js';
import { ValueSchema } from './schema.js';

const MAX_DECLARATION_BYTES = 8 * 1024 * 1024;

/** TypeScript declaration artifact and coverage evidence from a validated schema. */
export interface GeneratedValuesTypes {
  /** Deterministic UTF-8 declaration source exporting the Values type. */
  readonly declaration: string;
  /** Exact digest of the generated declaration bytes. */
  readonly digest: ContentDigest;
  /** Unknown regions excluded from the authoring contract. */
  readonly unknownRegions: readonly UnknownRegion[];
  /** Whether all reachable regions have schema coverage, not runtime certification. */
  readonly complete: boolean;
}

type TypedNode = Extract<SchemaNode, { kind: 'typed' }>;

function scalar(value: SchemaData): value is null | boolean | string | number {
  return value === null || typeof value !== 'object';
}

function scalarType(type: Exclude<SchemaType, 'object' | 'array'>): string {
  return type === 'integer' ? 'number' : type;
}

function combine(types: readonly string[], operator: ' | ' | ' & '): string {
  const unique = [...new Set(types)];
  if (unique.length === 0) return 'never';
  if (unique.length === 1) return unique[0] ?? 'never';
  return '(' + unique.join(operator) + ')';
}

class Emitter {
  #bytes = 0;

  #bounded(text: string): string {
    this.#bytes += Buffer.byteLength(text);
    if (this.#bytes > MAX_DECLARATION_BYTES) throw new TimonelError('VALUE_SCHEMA_LIMIT');
    return text;
  }

  objectBody(node: TypedNode, level: number): string {
    const indent = '  '.repeat(level);
    const fields = node.properties.map(
      (property) =>
        indent +
        'readonly ' +
        JSON.stringify(property.name) +
        (property.required ? '' : '?') +
        ': ' +
        this.type(property.schema, level) +
        ';',
    );
    if (
      node.additionalProperties !== false &&
      node.additionalProperties.kind !== 'unknown' &&
      node.additionalProperties.kind !== 'never'
    ) {
      // A TS string index signature also constrains named properties. JSON
      // Schema additionalProperties does not. For mixed objects, retain the
      // named contract without a misleading broad index signature. Runtime
      // validation remains required for all authoring.
      if (node.properties.length === 0) {
        fields.push(
          indent + 'readonly [key: string]: ' + this.type(node.additionalProperties, level) + ';',
        );
      }
    } else if (node.properties.length === 0) {
      fields.push(indent + 'readonly [key: string]: never;');
    }
    return this.#bounded(fields.join('\n'));
  }

  #typeFor(node: TypedNode, type: SchemaType, level: number): string {
    if (type === 'object')
      return '{\n' + this.objectBody(node, level + 1) + '\n' + '  '.repeat(level) + '}';
    if (type === 'array')
      return (
        'ReadonlyArray<' + (node.items === undefined ? 'never' : this.type(node.items, level)) + '>'
      );
    return scalarType(type);
  }

  type(node: SchemaNode, level: number): string {
    if (node.kind === 'unknown' || node.kind === 'never') return 'never';
    if (node.kind === 'union') {
      // An unknown branch of oneOf can overlap any other branch. Likewise,
      // an unknown allOf conjunct cannot be treated as an unconstrained type.
      // Block the entire affected expression conservatively.
      if (node.mode !== 'anyOf' && node.branches.some(hasUnknown)) return 'never';
      return this.#bounded(
        combine(
          node.branches.map((branch) => this.type(branch, level)),
          node.mode === 'allOf' ? ' & ' : ' | ',
        ),
      );
    }
    const structural = combine(
      node.types.map((type) => this.#typeFor(node, type, level)),
      ' | ',
    );
    // Literal constraints narrow the declared structure; never replace it.
    // This preserves coverage restrictions and type compatibility.
    const members = [structural];
    // Compound literals are runtime refinements: emitting them could
    // introduce fields in otherwise unknown object regions.
    if (node.constraints.enum !== undefined && node.constraints.enum.every(scalar))
      members.push(
        combine(
          node.constraints.enum.map((value) => this.#bounded(canonicalJson(value))).sort(),
          ' | ',
        ),
      );
    if (node.constraints.const !== undefined && scalar(node.constraints.const))
      members.push(this.#bounded(canonicalJson(node.constraints.const)));
    return this.#bounded(combine(members, ' & '));
  }
}

function hasUnknown(node: SchemaNode): boolean {
  if (node.kind === 'unknown') return true;
  if (node.kind === 'never') return false;
  if (node.kind === 'union') return node.branches.some(hasUnknown);
  return (
    node.properties.some((property) => hasUnknown(property.schema)) ||
    (node.additionalProperties !== false && hasUnknown(node.additionalProperties)) ||
    (node.items !== undefined && hasUnknown(node.items))
  );
}

/**
 * Generate deterministic TypeScript declarations for a verified values schema.
 * @param schema - Immutable coverage result from ValueSchema.read or fromArchive.
 * @returns Declaration source and its digest, with explicit coverage evidence.
 * @throws TimonelError for unvalidated input or excessive generated output.
 * @remarks Unknown regions generate never. JSON Schema refinements and exact
 * object membership require runtime validation. No network or filesystem IO.
 */
export function generateValuesTypes(schema: ValueSchema): GeneratedValuesTypes {
  if (!ValueSchema.is(schema)) throw new TimonelError('INVALID_INPUT');
  const emitter = new Emitter();
  const root = schema.root;
  const header =
    '// Generated by Timonel. Do not edit.\n' +
    '// Runtime validation against the admitted schema is required.\n\n';
  const declaration =
    header +
    (root.kind === 'typed' &&
    root.types.length === 1 &&
    root.types[0] === 'object' &&
    root.constraints.enum === undefined &&
    root.constraints.const === undefined
      ? 'export interface Values {\n' + emitter.objectBody(root, 1) + '\n}\n'
      : 'export type Values = ' + emitter.type(root, 0) + ';\n');
  if (Buffer.byteLength(declaration) > MAX_DECLARATION_BYTES)
    throw new TimonelError('VALUE_SCHEMA_LIMIT');
  return Object.freeze({
    declaration,
    digest: sha256(declaration),
    unknownRegions: schema.unknownRegions,
    complete: schema.complete,
  });
}

import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import type { ContentDigest } from '../compiler/digest.js';
import { MAX_SCHEMA_BYTES, MAX_SCHEMA_DEPTH, MAX_SCHEMA_NODES } from './schema-document.js';
import type { SchemaNode, UnknownRegion } from './schema-model.js';
import { deriveValueSchema, ValueSchema } from './schema.js';

const token = Symbol('supplemental-contract');
const MAX_CONTRACTS = 128;
const MAX_POINTER_BYTES = 256 * 1024;

function invalid(): never {
  throw new TimonelError('SUPPLEMENTAL_CONTRACT_INVALID');
}
function unsafe(): never {
  throw new TimonelError('SUPPLEMENTAL_CONTRACT_UNSAFE');
}
function limit(): never {
  throw new TimonelError('VALUE_SCHEMA_LIMIT');
}

function pointer(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    (value === '' || value.startsWith('/')) &&
    !/~(?![01])/.test(value) &&
    Buffer.from(value, 'utf8').toString('utf8') === value
  );
}

/**
 * An explicit, fully covered schema for a previously unconstrained region.
 * @remarks The pointer is a schema JSON Pointer, not a values-instance path.
 * References to a shared definition address every admitted occurrence.
 */
export class SupplementalContract {
  readonly #size: number;
  /** Target region in the original schema. */
  readonly pointer: string;
  /** Exact digest of the supplemental schema bytes. */
  readonly digest: ContentDigest;
  /** Validated, immutable supplemental schema. */
  readonly schema: ValueSchema;

  private constructor(key: typeof token, path: string, schema: ValueSchema, size: number) {
    if (key !== token || schema.provenance.digest === undefined) invalid();
    this.pointer = path;
    this.schema = schema;
    this.digest = schema.provenance.digest;
    this.#size = size;
    Object.freeze(this);
  }

  /** Check the private brand of a previously admitted contract. */
  static is(value: unknown): value is SupplementalContract {
    return typeof value === 'object' && value !== null && #size in value;
  }

  /**
   * Admit a supplemental schema from exact UTF-8 JSON bytes.
   * @param path - Schema JSON Pointer of an unconstrained or absent region.
   * @param bytes - Complete supported JSON Schema document.
   * @throws TimonelError if the schema is incomplete or its target is malformed.
   */
  static read(path: string, bytes: Uint8Array): SupplementalContract {
    if (!pointer(path) || types.isProxy(bytes) || !types.isUint8Array(bytes)) invalid();
    const schema = ValueSchema.read(bytes);
    if (!schema.complete) unsafe();
    return new SupplementalContract(token, path, schema, bytes.byteLength);
  }

  /** Number of original document bytes counted against the composition budget. */
  get byteLength(): number {
    return this.#size;
  }
}

function contractsByPointer(
  contracts: readonly SupplementalContract[],
): Map<string, SupplementalContract> {
  if (
    types.isProxy(contracts) ||
    !Array.isArray(contracts) ||
    Object.getPrototypeOf(contracts) !== Array.prototype ||
    Reflect.ownKeys(contracts).length !== contracts.length + 1 ||
    contracts.length === 0 ||
    contracts.length > MAX_CONTRACTS
  )
    invalid();
  let total = 0;
  const result = new Map<string, SupplementalContract>();
  for (let i = 0; i < contracts.length; i++) {
    const slot = Object.getOwnPropertyDescriptor(contracts, String(i));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    const contract: unknown = slot.value;
    if (!SupplementalContract.is(contract) || result.has(contract.pointer)) invalid();
    total += contract.byteLength;
    if (total > MAX_SCHEMA_BYTES) limit();
    result.set(contract.pointer, contract);
  }
  return result;
}

class Composition {
  readonly remaining: UnknownRegion[] = [];
  readonly used = new Set<string>();
  #nodes = 0;
  #pointerBytes = 0;

  constructor(private readonly contracts: ReadonlyMap<string, SupplementalContract>) {}

  visit(node: SchemaNode, depth: number, exclusive: boolean, prefix?: string): SchemaNode {
    if (++this.#nodes > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH) limit();
    const path = (prefix ?? '') + (node.kind === 'unknown' ? node.region.pointer : node.pointer);
    this.#pointerBytes += Buffer.byteLength(path);
    if (this.#pointerBytes > MAX_POINTER_BYTES) limit();
    if (node.kind === 'unknown') {
      if (prefix !== undefined) unsafe();
      const contract = this.contracts.get(node.region.pointer);
      if (!contract) {
        this.remaining.push(node.region);
        return node;
      }
      // Narrowing an exclusive branch can turn a previously invalid
      // overlapping oneOf into a valid one. Never rewrite such a branch.
      if (
        exclusive ||
        (node.region.reason !== 'unconstrained' && node.region.reason !== 'missing-schema')
      )
        unsafe();
      this.used.add(node.region.pointer);
      return this.visit(contract.schema.root, depth, exclusive, node.region.pointer);
    }
    if (node.kind === 'never') return Object.freeze({ ...node, pointer: path });
    if (node.kind === 'union') {
      const branches = node.branches.map((branch) =>
        this.visit(branch, depth + 1, exclusive || node.mode === 'oneOf', prefix),
      );
      return Object.freeze({ ...node, pointer: path, branches: Object.freeze(branches) });
    }
    const properties = node.properties.map((property) =>
      Object.freeze({
        ...property,
        schema: this.visit(property.schema, depth + 1, exclusive, prefix),
      }),
    );
    const additionalProperties =
      node.additionalProperties === false
        ? false
        : this.visit(node.additionalProperties, depth + 1, exclusive, prefix);
    const items =
      node.items === undefined ? undefined : this.visit(node.items, depth + 1, exclusive, prefix);
    return Object.freeze({
      ...node,
      pointer: path,
      properties: Object.freeze(properties),
      additionalProperties,
      ...(items === undefined ? {} : { items }),
    });
  }
}

/**
 * Narrow explicitly unconstrained regions without modifying the upstream schema.
 * @param schema - Original admitted coverage result.
 * @param contracts - Nonempty collection of complete, uniquely targeted contracts.
 * @returns New branded schema used by generation and runtime validation.
 * @throws TimonelError on unused, duplicate, unsafe or excessive contracts.
 * @remarks Missing schemas and genuinely unconstrained regions are eligible.
 * Unresolved upstream assertions and oneOf branch changes remain blocked.
 * Submit all contracts together against the original schema; original bytes
 * and provenance are never rewritten. This is an authoring contract, not a
 * substitute for Helm validation of the original chart.
 */
export function applySupplementalContracts(
  schema: ValueSchema,
  contracts: readonly SupplementalContract[],
): ValueSchema {
  if (!ValueSchema.is(schema) || schema.provenance.supplemental !== undefined) invalid();
  const byPointer = contractsByPointer(contracts);
  const composition = new Composition(byPointer);
  const root = composition.visit(schema.root, 0, false);
  if (composition.used.size !== byPointer.size) invalid();
  const supplemental = Object.freeze(
    [...byPointer.values()]
      .sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0))
      .map((contract) => Object.freeze({ pointer: contract.pointer, digest: contract.digest })),
  );
  return deriveValueSchema(
    Object.freeze({ ...schema.provenance, supplemental }),
    root,
    composition.remaining,
  );
}

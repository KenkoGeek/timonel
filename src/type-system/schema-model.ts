import type { CanonicalValue, ContentDigest } from '../compiler/digest.js';

/** JSON Schema primitive or collection type supported by the reader. */
export type SchemaType = 'null' | 'boolean' | 'string' | 'integer' | 'number' | 'object' | 'array';

/** Immutable JSON-compatible schema annotation or constraint value. */
export type SchemaData = CanonicalValue;

/** Evidence of an explicit supplemental authoring schema. */
export interface SupplementalSchemaEvidence {
  /** Target JSON Pointer in the original admitted schema. */
  readonly pointer: string;
  /** SHA-256 of the exact supplemental schema document. */
  readonly digest: ContentDigest;
}

/** Provenance of an imported values schema; a missing document is not inferred. */
export interface SchemaProvenance {
  /** Origin of the schema evidence. */
  readonly kind: 'schema' | 'missing';
  /** SHA-256 of original schema bytes, when supplied. */
  readonly digest?: ContentDigest;
  /** Supplemental authoring evidence, separate from the original schema digest. */
  readonly supplemental?: readonly SupplementalSchemaEvidence[];
}

/** Reasons a region cannot be safely translated into an authoring contract. */
export type UnknownReason =
  | 'missing-schema'
  | 'unconstrained'
  | 'unsupported-dialect'
  | 'unsupported-keyword'
  | 'external-reference'
  | 'unsupported-reference'
  | 'unresolved-reference'
  | 'recursive-reference'
  | 'untyped-region';

/** A schema location requiring an explicit supplemental typed contract. */
export interface UnknownRegion {
  /** JSON Pointer to the affected schema node, not the instance value. */
  readonly pointer: string;
  /** Fixed classification, without echoing external URI or annotation content. */
  readonly reason: UnknownReason;
}

/** A declared property, with presence independent of its nullable value type. */
export interface SchemaProperty {
  readonly name: string;
  readonly required: boolean;
  readonly schema: SchemaNode;
}

/** Supported constraints retained for subsequent runtime validation. */
export interface SchemaConstraints {
  readonly enum?: readonly SchemaData[];
  readonly const?: SchemaData;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly multipleOf?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly minProperties?: number;
  readonly maxProperties?: number;
}

/**
 * Normalized, immutable schema IR. Unknown nodes must never become permissive
 * authoring types. Constraint evaluation belongs to the runtime validator.
 */
export type SchemaNode =
  | Readonly<{ kind: 'unknown'; region: UnknownRegion }>
  | Readonly<{ kind: 'never'; pointer: string }>
  | Readonly<{
      kind: 'typed';
      pointer: string;
      types: readonly SchemaType[];
      properties: readonly SchemaProperty[];
      additionalProperties: false | SchemaNode;
      items?: SchemaNode;
      constraints: SchemaConstraints;
    }>
  | Readonly<{
      kind: 'union';
      pointer: string;
      mode: 'anyOf' | 'oneOf' | 'allOf';
      branches: readonly SchemaNode[];
    }>;

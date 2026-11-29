import type { DiagnosticReport } from '../contracts/diagnostics.js';
import type { SchemaData, SchemaNode, SchemaProvenance } from './schema-model.js';

/** Classification of a failed or indeterminate values check. */
export type ValidationCode =
  | 'VALUE_SCHEMA_VIOLATION'
  | 'VALUE_SCHEMA_UNKNOWN'
  | 'VALUE_VALIDATION_INPUT'
  | 'VALUE_VALIDATION_LIMIT';

/** Supported constraint identifiers, plus admission and coverage checks. */
export type ValidationKeyword =
  | 'type'
  | 'falseSchema'
  | 'required'
  | 'additionalProperties'
  | 'items'
  | 'enum'
  | 'const'
  | 'minimum'
  | 'maximum'
  | 'exclusiveMinimum'
  | 'exclusiveMaximum'
  | 'multipleOf'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'minItems'
  | 'maxItems'
  | 'uniqueItems'
  | 'minProperties'
  | 'maxProperties'
  | 'anyOf'
  | 'oneOf'
  | 'allOf'
  | 'coverage'
  | 'input'
  | 'budget';

/** A check failure with schema and instance provenance, never instance values. */
export interface ValuesValidationIssue {
  readonly code: ValidationCode;
  readonly keyword: ValidationKeyword;
  /** RFC 6901 pointer into the supplied values. */
  readonly instancePointer: string;
  /** RFC 6901 pointer into the admitted schema. */
  readonly schemaPointer: string;
}

/** Versioned validation result; success requires every applicable check to pass. */
export type ValuesValidationReport = DiagnosticReport &
  Readonly<{
    readonly valid: boolean;
    readonly provenance: SchemaProvenance;
    readonly issues: readonly ValuesValidationIssue[];
  }>;

/** @internal Trusted worker protocol; not a public serialization format. */
export interface ValidationRequest {
  readonly root: SchemaNode;
  readonly values: SchemaData;
}

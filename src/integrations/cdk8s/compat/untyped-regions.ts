import { TimonelError } from '../../../contracts/diagnostics.js';
import type { ChartValue, ChartValues } from '../../../contracts/chart-values.js';

// cdk8s-plus-34 2.0.66 generated declarations: these resource families
// transitively expose arbitrary JSON via any (including list variants).
// Require a separately typed constructor and complete schema for these
// resources. T085/T087 will replace this conservative gate with versioned
// schema-backed built-in and CRD coverage.
const schemaRequired = new Set([
  'internal.apiserver.k8s.io/StorageVersion',
  'apps/ControllerRevision',
  'apiextensions.k8s.io/CustomResourceDefinition',
  'resource.k8s.io/DeviceClass',
  'resource.k8s.io/ResourceClaim',
  'resource.k8s.io/ResourceClaimTemplate',
]);

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function mapping(value: ChartValue | undefined): value is ChartValues {
  return (
    value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
  );
}

// ObjectMeta, including embedded resource metadata, has an untyped
// ManagedFieldsEntry.fieldsV1 payload. The API server owns these fields;
// do not permit arbitrary field-set JSON through native generated bindings.
function hasUntypedManagedFields(value: ChartValue): boolean {
  if (Array.isArray(value)) return value.some(hasUntypedManagedFields);
  if (!mapping(value)) return false;
  const fields = value.managedFields;
  if (
    Array.isArray(fields) &&
    fields.some((field: ChartValue) => mapping(field) && Object.hasOwn(field, 'fieldsV1'))
  )
    return true;
  return Object.values(value).some(hasUntypedManagedFields);
}

/** @internal Fail closed on the arbitrary-JSON regions in the pinned declarations. */
export function assertTypedBuiltinManifest(resource: ChartValues): void {
  if (typeof resource.apiVersion !== 'string' || typeof resource.kind !== 'string') invalid();
  const group = resource.apiVersion.split('/')[0];
  const kind = resource.kind.replace(/List$/, '');
  if (schemaRequired.has(group + '/' + kind) || hasUntypedManagedFields(resource)) invalid();
}

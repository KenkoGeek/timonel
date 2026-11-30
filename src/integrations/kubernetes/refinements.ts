import { TimonelError } from '../../contracts/diagnostics.js';
import { schemaRecord } from '../../type-system/schema-document.js';
import type { SchemaData } from '../../type-system/schema-model.js';
import type { SchemaBackedKind } from './schema.js';

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function label(value: SchemaData | undefined): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)
  );
}
function dns(value: SchemaData | undefined): boolean {
  return typeof value === 'string' && value.length <= 253 && value.split('.').every(label);
}
function segment(value: SchemaData | undefined): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 253 &&
    value !== '.' &&
    value !== '..' &&
    !/[/%]/.test(value) &&
    [...value].every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
  );
}
function labelValue(value: SchemaData | undefined, empty = false): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 63 &&
    ((empty && value === '') || /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(value))
  );
}
function qualified(value: SchemaData | undefined): boolean {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  return parts.length === 1
    ? labelValue(parts[0])
    : parts.length === 2 && dns(parts[0]) && labelValue(parts[1]);
}

function bindings(
  kind: 'RoleBinding' | 'ClusterRoleBinding',
  value: Readonly<Record<string, SchemaData>>,
): void {
  const ref = value.roleRef;
  if (
    !schemaRecord(ref) ||
    ref.apiGroup !== 'rbac.authorization.k8s.io' ||
    !segment(ref.name) ||
    (ref.kind !== 'ClusterRole' && (kind !== 'RoleBinding' || ref.kind !== 'Role'))
  )
    invalid();
  if (Array.isArray(value.subjects))
    for (const subject of value.subjects) {
      if (!schemaRecord(subject) || typeof subject.name !== 'string' || subject.name.length === 0)
        invalid();
      if (subject.kind === 'ServiceAccount') {
        if (
          !dns(subject.name) ||
          (subject.apiGroup !== undefined && subject.apiGroup !== '') ||
          (kind === 'ClusterRoleBinding' && subject.namespace === undefined) ||
          (subject.namespace !== undefined && !label(subject.namespace))
        )
          invalid();
      } else if (subject.kind === 'User' || subject.kind === 'Group') {
        // Require explicit group rather than depending on API-server defaults.
        if (subject.apiGroup !== 'rbac.authorization.k8s.io' || subject.namespace !== undefined)
          invalid();
      } else invalid();
    }
}

function storage(value: Readonly<Record<string, SchemaData>>): void {
  if (typeof value.provisioner !== 'string' || !qualified(value.provisioner.toLowerCase()))
    invalid();
  if (value.parameters !== undefined) {
    if (!schemaRecord(value.parameters)) invalid();
    const entries = Object.entries(value.parameters);
    if (entries.length > 512) invalid();
    let bytes = 0;
    for (const [key, parameter] of entries) {
      if (!key || key === '__proto__' || typeof parameter !== 'string') invalid();
      bytes += Buffer.byteLength(key) + Buffer.byteLength(parameter);
    }
    if (bytes > 256 * 1024) invalid();
  }
  if (Array.isArray(value.allowedTopologies))
    for (const term of value.allowedTopologies) {
      if (!schemaRecord(term)) invalid();
      const keys = new Set<string>();
      if (Array.isArray(term.matchLabelExpressions))
        for (const match of term.matchLabelExpressions) {
          if (
            !schemaRecord(match) ||
            typeof match.key !== 'string' ||
            !qualified(match.key) ||
            keys.has(match.key) ||
            !Array.isArray(match.values) ||
            match.values.length === 0 ||
            match.values.some((item) => !labelValue(item, true)) ||
            new Set(match.values).size !== match.values.length
          )
            invalid();
          keys.add(match.key);
        }
    }
}

function ingress(value: Readonly<Record<string, SchemaData>>): void {
  if (!schemaRecord(value.spec)) invalid();
  const controller = value.spec.controller;
  if (typeof controller !== 'string' || controller.length > 250) invalid();
  const slash = controller.indexOf('/');
  // Conservative domain-prefixed path subset; no URL scheme or whitespace.
  if (
    slash < 1 ||
    !dns(controller.slice(0, slash)) ||
    !/^[A-Za-z0-9._~!$&'()*+,;=:@/-]+$/.test(controller.slice(slash + 1))
  )
    invalid();
  const params = value.spec.parameters;
  if (params !== undefined) {
    if (
      !schemaRecord(params) ||
      !segment(params.kind) ||
      !segment(params.name) ||
      (params.apiGroup !== undefined && !dns(params.apiGroup))
    )
      invalid();
    if (params.scope === 'Namespace') {
      if (!label(params.namespace)) invalid();
    } else if (params.scope !== 'Cluster' || params.namespace !== undefined) invalid();
  }
}

/** Additional policy for the closed profiles, not a replacement for API admission. */
export function assertExtendedRefinements(
  kind: SchemaBackedKind,
  value: Readonly<Record<string, SchemaData>>,
): void {
  if (kind === 'RoleBinding' || kind === 'ClusterRoleBinding') bindings(kind, value);
  else if (kind === 'StorageClass') storage(value);
  else if (kind === 'IngressClass') ingress(value);
  else if (kind === 'RuntimeClass') {
    if (!label(value.handler)) invalid();
    if (value.scheduling !== undefined) {
      if (!schemaRecord(value.scheduling)) invalid();
      const selector = value.scheduling.nodeSelector;
      if (selector !== undefined) {
        if (!schemaRecord(selector)) invalid();
        for (const [key, item] of Object.entries(selector))
          if (key === '__proto__' || !qualified(key) || !labelValue(item, true)) invalid();
      }
    }
  }
}

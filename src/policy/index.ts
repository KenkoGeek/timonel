import { types } from 'node:util';
import { isMap, type YAMLMap } from 'yaml';
import { diagnosticReport, TimonelError, type DiagnosticReport } from '../contracts/diagnostics.js';
import { isContentDigest, sha256, type ContentDigest } from '../compiler/digest.js';
import { MAX_RENDER_BYTES, readRenderedDocuments } from './rendered.js';

/** Explicit association with a rendered artifact; not proof of Helm execution. */
export interface RenderedPolicyInput {
  /** Declared digest of the compiled artifact under evaluation. */
  readonly artifactDigest: ContentDigest;
  /** Declared fingerprint of the capability profile used for rendering. */
  readonly capabilityFingerprint: ContentDigest;
  /** Read-only YAML render evidence, never an authoring or synthesis input. */
  readonly renderedYaml: string;
}

/** Optional policy selection; structural and declared-identity checks are mandatory. */
export interface PolicyOptions {
  /** Block nonempty data or stringData mappings on rendered core Secrets. Default false. */
  readonly denyInlineSecretData?: boolean;
}

/** Versioned policy rule identifiers. */
export type PolicyRuleId =
  'resource-envelope' | 'unique-declared-identity' | 'no-inline-secret-data';
/** Explicit decision for an individual policy rule. */
export type PolicyRuleStatus = 'pass' | 'blocked' | 'unknown';
/** Fixed redacted policy finding identifiers. */
export type PolicyFindingCode =
  | 'POLICY_RENDER_INVALID'
  | 'POLICY_RENDER_UNSUPPORTED'
  | 'POLICY_RESOURCE_INVALID'
  | 'POLICY_IDENTITY_DUPLICATE'
  | 'POLICY_IDENTITY_UNKNOWN'
  | 'POLICY_SECRET_PAYLOAD'
  | 'POLICY_RULE_NOT_EVALUATED';

/** Redacted evidence: document ordinal and catalog code, never a raw resource identifier or value. */
export interface PolicyFinding {
  /** Stable rule identifier. */
  readonly rule: PolicyRuleId;
  /** Rule semantics version. */
  readonly ruleVersion: 1;
  /** Fixed diagnostic identifier. */
  readonly code: PolicyFindingCode;
  /** One-based document ordinal, including intervening empty YAML documents. */
  readonly document: number;
}

/** Evaluation summary for a selected policy rule. */
export interface PolicyRuleResult {
  /** Stable rule identifier. */
  readonly rule: PolicyRuleId;
  /** Rule semantics version. */
  readonly ruleVersion: 1;
  /** Blocked takes precedence over unknown, and unknown over pass. */
  readonly status: PolicyRuleStatus;
}

/** Immutable, redacted result for the exact supplied rendered bytes and selected rules. */
export interface PolicyReport {
  /** Policy envelope schema version. */
  readonly schemaVersion: 1;
  /** Standard operation outcome, diagnostics and exit code. */
  readonly report: DiagnosticReport;
  /** Declared input artifact digest. */
  readonly artifactDigest: ContentDigest;
  /** Declared input capability fingerprint. */
  readonly capabilityFingerprint: ContentDigest;
  /** SHA-256 of the supplied rendered UTF-8 bytes; not a secrecy guarantee. */
  readonly renderDigest: ContentDigest;
  /** Number of nonempty rendered documents, including unsupported or invalid documents. */
  readonly documentCount: number;
  /** Every active rule, with an explicit result. */
  readonly rules: readonly PolicyRuleResult[];
  /** Redacted findings in deterministic document/rule order. */
  readonly findings: readonly PolicyFinding[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function data(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) invalid();
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid();
  const result = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalid();
    const slot = Object.getOwnPropertyDescriptor(value, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    result.set(key, slot.value);
  }
  return Object.fromEntries(result);
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}

interface Resource {
  readonly group: string;
  readonly kind: string;
  readonly name: string | undefined;
  readonly namespace: string;
}

function envelope(root: YAMLMap): Resource | 'invalid' | 'unsupported' {
  const api: unknown = root.get('apiVersion');
  const kind: unknown = root.get('kind');
  if (!text(api) || !text(kind) || !/^[A-Za-z][A-Za-z0-9]*$/.test(kind)) return 'invalid';
  const parts = api.split('/');
  if (parts.length > 2 || parts.some((part) => !/^[a-z0-9][a-z0-9.-]*$/.test(part)))
    return 'invalid';
  // Generic and typed list wrappers require explicit list expansion support.
  if (kind === 'List' || (kind.endsWith('List') && root.has('items'))) return 'unsupported';
  const metadata = root.get('metadata', true);
  if (!isMap(metadata)) return 'invalid';
  const name: unknown = metadata.get('name');
  const generated: unknown = metadata.get('generateName');
  const ns: unknown = metadata.get('namespace');
  if (
    (name !== undefined && name !== '' && !text(name)) ||
    (generated !== undefined && generated !== '' && !text(generated)) ||
    (ns !== undefined && ns !== '' && !text(ns))
  )
    return 'invalid';
  if (!text(name) && !text(generated)) return 'invalid';
  return {
    group: parts.length === 2 ? (parts[0] ?? '') : '',
    kind,
    name: text(name) ? name : undefined,
    namespace: text(ns) ? ns : '',
  };
}

function status(code: PolicyFindingCode): Exclude<PolicyRuleStatus, 'pass'> {
  switch (code) {
    case 'POLICY_RENDER_INVALID':
    case 'POLICY_RESOURCE_INVALID':
    case 'POLICY_IDENTITY_DUPLICATE':
    case 'POLICY_SECRET_PAYLOAD':
      return 'blocked';
    default:
      return 'unknown';
  }
}

function inlinePayload(root: YAMLMap): 'present' | 'unknown' | 'absent' {
  let unknown = false;
  for (const field of ['data', 'stringData']) {
    if (!root.has(field)) continue;
    const value = root.get(field, true);
    if (isMap(value)) {
      if (value.items.length) return 'present';
    } else if (!(
      value === null ||
      value === undefined ||
      (typeof value === 'object' && 'value' in value && value.value === null)
    ))
      unknown = true;
  }
  return unknown ? 'unknown' : 'absent';
}

/**
 * Evaluate explicitly selected offline policies against rendered YAML evidence.
 * @param input - Exact render text and declared artifact/capability association.
 * @param options - Optional prohibition of inline Secret payloads.
 * @returns A versioned immutable redacted policy report. Blocked/unknown evidence
 * produces exit code 3/4; success means only the selected rules passed.
 * @throws TimonelError for invalid boundary inputs or admission budget exhaustion.
 * @remarks No authoring, Helm execution, Kubernetes discovery, OpenAPI validation,
 * live admission, hook execution or general secret detection. Identity uses
 * declared group/kind/name/namespace; differing namespaces for the same
 * group/kind/name require scope evidence. Lists and generated names are explicit
 * unknowns. A passing report is not an authorization to install.
 */
export function evaluateRenderedPolicy(
  input: RenderedPolicyInput,
  options: PolicyOptions = {},
): PolicyReport {
  const boundary = data(input, ['artifactDigest', 'capabilityFingerprint', 'renderedYaml']);
  const { artifactDigest, capabilityFingerprint, renderedYaml } = boundary;
  const selection = data(options, ['denyInlineSecretData']);
  const deny = Object.hasOwn(selection, 'denyInlineSecretData')
    ? selection.denyInlineSecretData
    : undefined;
  if (
    !Object.hasOwn(boundary, 'artifactDigest') ||
    !Object.hasOwn(boundary, 'capabilityFingerprint') ||
    !Object.hasOwn(boundary, 'renderedYaml') ||
    !isContentDigest(artifactDigest) ||
    !isContentDigest(capabilityFingerprint) ||
    typeof renderedYaml !== 'string' ||
    (deny !== undefined && typeof deny !== 'boolean')
  )
    invalid();
  if (Buffer.byteLength(renderedYaml, 'utf8') > MAX_RENDER_BYTES)
    throw new TimonelError('POLICY_RENDER_LIMIT');
  const renderDigest = sha256(renderedYaml);
  const documents = readRenderedDocuments(renderedYaml);
  const active: PolicyRuleId[] = ['resource-envelope', 'unique-declared-identity'];
  if (deny === true) active.push('no-inline-secret-data');
  const findings: PolicyFinding[] = [];
  const decisions = new Map<PolicyRuleId, PolicyRuleStatus>(active.map((rule) => [rule, 'pass']));
  const identities = new Map<string, Set<string>>();
  function finding(rule: PolicyRuleId, code: PolicyFindingCode, document: number): void {
    const current = decisions.get(rule);
    const next = status(code);
    if (current !== 'blocked') decisions.set(rule, next);
    findings.push(Object.freeze({ rule, ruleVersion: 1, code, document }));
  }
  function unavailable(document: number, code: PolicyFindingCode): void {
    finding('resource-envelope', code, document);
    for (const rule of active.slice(1)) finding(rule, 'POLICY_RULE_NOT_EVALUATED', document);
  }
  for (const doc of documents) {
    if (doc.kind !== 'resource') {
      unavailable(
        doc.document,
        doc.kind === 'invalid' ? 'POLICY_RENDER_INVALID' : 'POLICY_RENDER_UNSUPPORTED',
      );
      continue;
    }
    const resource = envelope(doc.resource);
    if (typeof resource === 'string') {
      unavailable(
        doc.document,
        resource === 'invalid' ? 'POLICY_RESOURCE_INVALID' : 'POLICY_RENDER_UNSUPPORTED',
      );
      continue;
    }
    if (resource.name === undefined) {
      finding('unique-declared-identity', 'POLICY_IDENTITY_UNKNOWN', doc.document);
    } else {
      const identity = JSON.stringify([resource.group, resource.kind, resource.name]);
      const namespaces = identities.get(identity) ?? new Set<string>();
      if (namespaces.has(resource.namespace)) {
        finding('unique-declared-identity', 'POLICY_IDENTITY_DUPLICATE', doc.document);
      } else if (namespaces.size) {
        finding('unique-declared-identity', 'POLICY_IDENTITY_UNKNOWN', doc.document);
      }
      namespaces.add(resource.namespace);
      identities.set(identity, namespaces);
    }
    if (deny === true && resource.group === '' && resource.kind === 'Secret') {
      const payload = inlinePayload(doc.resource);
      if (payload !== 'absent')
        finding(
          'no-inline-secret-data',
          payload === 'present' ? 'POLICY_SECRET_PAYLOAD' : 'POLICY_RULE_NOT_EVALUATED',
          doc.document,
        );
    }
  }
  const rules: PolicyRuleResult[] = active.map((rule) =>
    Object.freeze({
      rule,
      ruleVersion: 1,
      status: decisions.get(rule) ?? 'unknown',
    }),
  );
  return Object.freeze({
    schemaVersion: 1,
    report: diagnosticReport([...new Set(findings.map((finding) => finding.code))]),
    artifactDigest,
    capabilityFingerprint,
    renderDigest,
    documentCount: documents.length,
    rules: Object.freeze(rules),
    findings: Object.freeze(findings),
  });
}

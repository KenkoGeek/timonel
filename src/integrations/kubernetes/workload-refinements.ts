import { isIP } from 'node:net';
import { TimonelError } from '../../contracts/diagnostics.js';
import { schemaRecord } from '../../type-system/schema-document.js';
import type { SchemaData } from '../../type-system/schema-model.js';
import type { SchemaBackedKind } from './schema.js';

type RecordData = Readonly<Record<string, SchemaData>>;
function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function record(value: SchemaData | undefined): RecordData {
  if (!schemaRecord(value)) invalid();
  return value;
}
function array(value: SchemaData | undefined): readonly SchemaData[] {
  if (!Array.isArray(value)) invalid();
  return value;
}
function text(value: SchemaData | undefined): string {
  if (typeof value !== 'string' || !value.trim()) invalid();
  return value;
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
function qualified(value: string): boolean {
  const parts = value.split('/');
  return (
    parts.length <= 2 &&
    (parts.length === 1 || dns(parts[0])) &&
    /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$/.test(parts.at(-1) ?? '')
  );
}
/** @internal Validate bounded selector labels. */
export function labels(value: SchemaData | undefined, nonempty = false): RecordData {
  const data = record(value);
  if (nonempty && Object.keys(data).length === 0) invalid();
  for (const [key, val] of Object.entries(data))
    if (
      !qualified(key) ||
      key === '__proto__' ||
      typeof val !== 'string' ||
      val.length > 63 ||
      (val !== '' && !/^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(val))
    )
      invalid();
  return data;
}
/** @internal Check authored metadata maps before binding serialization. */
export function metadataMaps(metadata: RecordData): void {
  if (metadata.labels !== undefined) labels(metadata.labels);
  if (metadata.annotations !== undefined) {
    let bytes = 0;
    for (const [key, val] of Object.entries(record(metadata.annotations))) {
      if (!qualified(key) || key === '__proto__' || typeof val !== 'string') invalid();
      bytes += Buffer.byteLength(key) + Buffer.byteLength(val);
    }
    if (bytes > 256 * 1024) invalid();
  }
}

function integer(value: SchemaData | undefined, min: number, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    invalid();
  return value;
}
function port(value: SchemaData | undefined): number {
  return integer(value, 1, 65535);
}
function targetPort(value: SchemaData | undefined): void {
  if (typeof value === 'number') port(value);
  else if (
    typeof value !== 'string' ||
    value.length > 15 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) ||
    !/[a-z]/.test(value) ||
    value.includes('--')
  )
    invalid();
}
function unique(values: readonly SchemaData[]): void {
  if (new Set(values).size !== values.length) invalid();
}
function quantity(value: SchemaData): void {
  // Deliberately narrow nonnegative decimal/SI suffix subset. Exponent notation
  // and arbitrary precision numeric inputs remain outside this profile.
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/.test(value)
  )
    invalid();
}
function pod(spec: RecordData): void {
  const containers = array(spec.containers);
  if (!containers.length) invalid();
  const names = new Set<string>();
  for (const item of containers) {
    const c = record(item);
    const name = text(c.name);
    if (!label(name) || names.has(name) || /\s/.test(text(c.image))) invalid();
    names.add(name);
    if (c.ports !== undefined) {
      const names = new Set<string>();
      for (const item of array(c.ports)) {
        const p = record(item);
        port(p.containerPort);
        if (p.name !== undefined) {
          targetPort(p.name);
          const name = text(p.name);
          if (names.has(name)) invalid();
          names.add(name);
        }
      }
    }
    if (c.env !== undefined) {
      const envNames = new Set<string>();
      for (const item of array(c.env)) {
        const name = text(record(item).name);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || envNames.has(name)) invalid();
        envNames.add(name);
      }
    }
    if (c.resources !== undefined) {
      const resources = record(c.resources);
      for (const key of ['requests', 'limits'])
        if (resources[key] !== undefined)
          for (const [name, value] of Object.entries(record(resources[key]))) {
            if (!qualified(name) || name === '__proto__') invalid();
            quantity(value);
          }
    }
  }
  if (spec.nodeSelector !== undefined) labels(spec.nodeSelector);
  for (const key of ['serviceAccountName', 'runtimeClassName'])
    if (spec[key] !== undefined && !dns(spec[key])) invalid();
  if (spec.imagePullSecrets !== undefined)
    for (const ref of array(spec.imagePullSecrets)) if (!dns(record(ref).name)) invalid();
}
/** @internal Validate the restricted label selector. */
export function selector(value: SchemaData | undefined): void {
  const data = record(value);
  if (data.matchLabels !== undefined) labels(data.matchLabels);
}
function matchResources(value: SchemaData | undefined, required: boolean): void {
  const match = record(value);
  for (const key of ['namespaceSelector', 'objectSelector'])
    if (match[key] !== undefined) selector(match[key]);
  if (match.resourceRules === undefined) {
    if (required) invalid();
    return;
  }
  const rules = array(match.resourceRules);
  if (required && !rules.length) invalid();
  for (const entry of rules) {
    const rule = record(entry);
    for (const key of ['apiGroups', 'apiVersions', 'operations', 'resources']) {
      const values = array(rule[key]);
      if (!values.length) invalid();
      unique(values);
      if (values.includes('*') && values.length !== 1) invalid();
      for (const value of values)
        if (key === 'apiGroups' && value === '') continue;
        else text(value);
    }
  }
}
/** Conservative semantic checks applied before construction and after synthesis. */
export function assertWorkloadRefinements(kind: SchemaBackedKind, value: RecordData): void {
  switch (kind) {
    case 'Pod':
      pod(record(value.spec));
      break;
    case 'Deployment':
    case 'StatefulSet':
    case 'DaemonSet':
    case 'Job': {
      const spec = record(value.spec),
        template = record(spec.template);
      if (template.metadata !== undefined) metadataMaps(record(template.metadata));
      pod(record(template.spec));
      for (const key of [
        'replicas',
        'minReadySeconds',
        'revisionHistoryLimit',
        'backoffLimit',
        'completions',
        'parallelism',
        'ttlSecondsAfterFinished',
      ])
        if (spec[key] !== undefined) integer(spec[key], 0);
      if (kind !== 'Job') {
        const selected = labels(record(spec.selector).matchLabels, true),
          actual = labels(record(template.metadata).labels, true);
        for (const [key, val] of Object.entries(selected)) if (actual[key] !== val) invalid();
        if (
          spec.progressDeadlineSeconds !== undefined &&
          integer(spec.progressDeadlineSeconds, 1) <= Number(spec.minReadySeconds ?? 0)
        )
          invalid();
      }
      break;
    }
    case 'CronJob':
      assertWorkloadRefinements('Job', { spec: record(record(value.spec).jobTemplate).spec! });
      break;
    case 'Service': {
      const spec = record(value.spec);
      labels(spec.selector, true);
      if (
        spec.clusterIP !== undefined &&
        spec.clusterIP !== 'None' &&
        (typeof spec.clusterIP !== 'string' || !isIP(spec.clusterIP))
      )
        invalid();
      const ports = array(spec.ports);
      if (!ports.length) invalid();
      const names = new Set<string>();
      const pairs = new Set<string>();
      for (const entry of ports) {
        const p = record(entry);
        const pair = String(port(p.port)) + '/' + String(p.protocol ?? 'TCP');
        if (pairs.has(pair)) invalid();
        pairs.add(pair);
        if (p.name !== undefined) {
          const name = text(p.name);
          if (!label(name) || names.has(name)) invalid();
          names.add(name);
        } else if (ports.length > 1) invalid();
        if (p.targetPort !== undefined) targetPort(p.targetPort);
      }
      break;
    }
    case 'NetworkPolicy': {
      const spec = record(value.spec);
      selector(spec.podSelector);
      const types = array(spec.policyTypes);
      if (!types.length) invalid();
      unique(types);
      for (const direction of ['ingress', 'egress']) {
        if (spec[direction] === undefined) continue;
        if (!types.includes(direction === 'ingress' ? 'Ingress' : 'Egress')) invalid();
        for (const item of array(spec[direction])) {
          const rule = record(item);
          const peers = rule[direction === 'ingress' ? 'from' : 'to'];
          if (peers !== undefined)
            for (const item of array(peers)) {
              const peer = record(item);
              for (const key of ['namespaceSelector', 'podSelector'])
                if (peer[key] !== undefined) selector(peer[key]);
            }
          if (rule.ports !== undefined)
            for (const item of array(rule.ports)) {
              const p = record(item);
              if (p.port !== undefined) targetPort(p.port);
              if (
                p.endPort !== undefined &&
                (typeof p.port !== 'number' || port(p.endPort) < p.port)
              )
                invalid();
            }
        }
      }
      break;
    }
    case 'HorizontalPodAutoscaler': {
      const spec = record(value.spec);
      const min = integer(spec.minReplicas, 1);
      integer(spec.maxReplicas, min);
      if (!dns(record(spec.scaleTargetRef).name)) invalid();
      const metrics = array(spec.metrics);
      if (!metrics.length) invalid();
      const names = new Set<string>();
      for (const item of metrics) {
        const resource = record(record(item).resource),
          name = text(resource.name);
        if (names.has(name)) invalid();
        names.add(name);
        integer(record(resource.target).averageUtilization, 1);
      }
      break;
    }
    case 'ValidatingAdmissionPolicy': {
      const spec = record(value.spec);
      matchResources(spec.matchConstraints, true);
      const validations = array(spec.validations);
      if (!validations.length) invalid();
      for (const entry of validations) text(record(entry).expression);
      break;
    }
    case 'ValidatingAdmissionPolicyBinding': {
      const spec = record(value.spec);
      if (!dns(spec.policyName)) invalid();
      const actions = array(spec.validationActions);
      if (!actions.length || (actions.includes('Deny') && actions.includes('Warn'))) invalid();
      unique(actions);
      if (spec.matchResources !== undefined) matchResources(spec.matchResources, false);
      break;
    }
  }
}

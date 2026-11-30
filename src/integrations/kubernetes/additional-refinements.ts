import { isIP } from 'node:net';
import { TimonelError } from '../../contracts/diagnostics.js';
import { schemaRecord } from '../../type-system/schema-document.js';
import type { SchemaData } from '../../type-system/schema-model.js';
import type { SchemaBackedKind } from './schema.js';
import { labels, selector } from './workload-refinements.js';

type Data = Readonly<Record<string, SchemaData>>;
function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function record(value: SchemaData | undefined): Data {
  if (!schemaRecord(value)) invalid();
  return value;
}
function array(value: SchemaData | undefined): readonly SchemaData[] {
  if (!Array.isArray(value)) invalid();
  return value;
}
function integer(value: SchemaData | undefined, min: number, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    invalid();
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
function host(value: SchemaData | undefined): void {
  const name = text(value);
  const suffix = name.startsWith('*.') ? name.slice(2) : name;
  if (name.length > 253 || !dns(suffix) || isIP(suffix)) invalid();
}
function cron(value: SchemaData | undefined): void {
  // Closed numeric five-field subset. Names, macros, '?' and CRON_TZ are
  // excluded; Kubernetes remains authoritative for actual scheduling.
  const expression = text(value);
  if (expression.length > 256) invalid();
  const fields = expression.split(/[ \t]+/);
  const limits = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 6],
  ] as const;
  if (fields.length !== limits.length) invalid();
  for (let i = 0; i < fields.length; i++) {
    const [min, max] = limits[i]!;
    for (const part of fields[i]!.split(',')) {
      const match = /^(\*|[0-9]{1,2}(?:-[0-9]{1,2})?)(?:\/([0-9]{1,2}))?$/.exec(part);
      if (!match) invalid();
      const base = match[1]!;
      const step = match[2];
      if (step !== undefined && (Number(step) < 1 || Number(step) > max - min + 1)) invalid();
      if (base === '*') continue;
      const [start, end] = base.split('-').map(Number);
      if (
        start === undefined ||
        start < min ||
        start > max ||
        (end !== undefined && (end < start || end > max)) ||
        (step !== undefined && end === undefined)
      )
        invalid();
    }
  }
}
function backend(value: SchemaData | undefined): void {
  const service = record(record(value).service);
  if (!label(service.name)) invalid();
  const port = record(service.port);
  if ((port.name === undefined) === (port.number === undefined)) invalid();
  if (port.number !== undefined) integer(port.number, 1, 65535);
  if (port.name !== undefined) {
    const name = text(port.name);
    if (!label(name) || name.length > 15 || !/[a-z]/.test(name) || name.includes('--')) invalid();
  }
}
function ingress(spec: Data): void {
  if (spec.ingressClassName !== undefined && !dns(spec.ingressClassName)) invalid();
  if (spec.defaultBackend !== undefined) backend(spec.defaultBackend);
  const rules = spec.rules === undefined ? [] : array(spec.rules);
  if (spec.defaultBackend === undefined && !rules.length) invalid();
  for (const item of rules) {
    const rule = record(item);
    if (rule.host !== undefined) host(rule.host);
    const paths = array(record(rule.http).paths);
    if (!paths.length) invalid();
    for (const item of paths) {
      const path = record(item),
        name = text(path.path);
      if (
        !name.startsWith('/') ||
        /[\s?#]/.test(name) ||
        name.includes('//') ||
        name.split('/').some((s) => s === '.' || s === '..') ||
        /%2f|%2e/i.test(name)
      )
        invalid();
      backend(path.backend);
    }
  }
  if (spec.tls !== undefined)
    for (const item of array(spec.tls)) {
      const tls = record(item);
      if (tls.secretName !== undefined && !dns(tls.secretName)) invalid();
      if (tls.hosts !== undefined) for (const name of array(tls.hosts)) host(name);
    }
}
function storageQuantity(value: SchemaData | undefined): bigint {
  // Use a conservative positive storage quantity subset, rather than
  // approximate floating-point comparisons or Kubernetes quantity rounding.
  const raw = text(value);
  const match = /^([0-9]{1,18})(?:([KMGTEP]i|[kMGTEP]))?$/.exec(raw);
  if (!match || BigInt(match[1]!) <= 0n) invalid();
  const suffix = match[2] ?? '';
  const binary = suffix.endsWith('i');
  const power = suffix === '' ? 0 : 'kMGTPE'.toUpperCase().indexOf(suffix[0]!.toUpperCase()) + 1;
  const bytes = BigInt(match[1]!) * (binary ? 1024n : 1000n) ** BigInt(power);
  if (power < 0 || bytes > 9223372036854775807n) invalid();
  return bytes;
}
function pvc(spec: Data): void {
  const modes = array(spec.accessModes);
  if (
    !modes.length ||
    new Set(modes).size !== modes.length ||
    (modes.includes('ReadWriteOncePod') && modes.length > 1)
  )
    invalid();
  if (
    spec.storageClassName !== undefined &&
    spec.storageClassName !== '' &&
    !dns(spec.storageClassName)
  )
    invalid();
  if (spec.selector !== undefined) selector(spec.selector);
  const resources = record(spec.resources);
  const storage = (value: SchemaData | undefined) => {
    const values = record(value);
    if (Object.keys(values).length !== 1 || !Object.hasOwn(values, 'storage')) invalid();
    return storageQuantity(values.storage);
  };
  const requested = storage(resources.requests);
  if (resources.limits !== undefined && storage(resources.limits) < requested) invalid();
}
function disruptionBound(value: SchemaData | undefined): void {
  if (typeof value === 'number') integer(value, 0);
  else if (typeof value !== 'string' || !/^(?:100|[1-9]?[0-9])%$/.test(value)) invalid();
}
function hpa(spec: Data): void {
  if (spec.behavior === undefined) return;
  const behavior = record(spec.behavior);
  for (const key of ['scaleUp', 'scaleDown']) {
    if (behavior[key] === undefined) continue;
    const rules = record(behavior[key]);
    if (rules.stabilizationWindowSeconds !== undefined)
      integer(rules.stabilizationWindowSeconds, 0, 3600);
    if (rules.policies !== undefined) {
      const policies = array(rules.policies);
      if (!policies.length) invalid();
      for (const item of policies) {
        const policy = record(item);
        integer(policy.periodSeconds, 1, 1800);
        integer(policy.value, 1);
      }
    }
  }
}
function policy(spec: Data): void {
  for (const key of ['matchConditions', 'variables', 'auditAnnotations']) {
    if (spec[key] === undefined) continue;
    const values = array(spec[key]),
      names = new Set<string>();
    if (values.length > 64) invalid();
    for (const item of values) {
      const entry = record(item),
        name = text(entry[key === 'auditAnnotations' ? 'key' : 'name']);
      if (names.has(name) || name.length > 63) invalid();
      names.add(name);
      if (key === 'variables' ? !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) : !label(name)) invalid();
      if (text(entry[key === 'auditAnnotations' ? 'valueExpression' : 'expression']).length > 16384)
        invalid();
    }
  }
}

/** Additional restricted authoring checks, independent of controller execution. */
export function assertAdditionalRefinements(kind: SchemaBackedKind, value: Data): void {
  switch (kind) {
    case 'StatefulSet':
      if (!label(record(value.spec).serviceName)) invalid();
      break;
    case 'CronJob': {
      if (text(record(value.metadata).name).length > 52) invalid();
      const spec = record(value.spec);
      cron(spec.schedule);
      for (const key of ['successfulJobsHistoryLimit', 'failedJobsHistoryLimit'])
        if (spec[key] !== undefined) integer(spec[key], 0);
      if (spec.startingDeadlineSeconds !== undefined)
        integer(spec.startingDeadlineSeconds, 0, Number.MAX_SAFE_INTEGER);
      if (spec.timeZone !== undefined) {
        const zone = text(spec.timeZone);
        if (
          zone.length > 128 ||
          !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone) ||
          zone === 'Local'
        )
          invalid();
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
        } catch {
          invalid();
        }
      }
      break;
    }
    case 'Ingress':
      ingress(record(value.spec));
      break;
    case 'PersistentVolumeClaim':
      pvc(record(value.spec));
      break;
    case 'PodDisruptionBudget': {
      const spec = record(value.spec);
      if ((spec.minAvailable === undefined) === (spec.maxUnavailable === undefined)) invalid();
      disruptionBound(spec.minAvailable ?? spec.maxUnavailable);
      // Do not silently select every pod in a namespace.
      labels(record(spec.selector).matchLabels, true);
      break;
    }
    case 'HorizontalPodAutoscaler':
      hpa(record(value.spec));
      break;
    case 'ValidatingAdmissionPolicy':
      policy(record(value.spec));
      break;
  }
}

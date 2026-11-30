import { ApiObject } from 'cdk8s';
import type { KubeJob, KubePod } from '../integrations/cdk8s/compat/index.js';
import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import { snapshotMapping, type ChartValues } from '../contracts/chart-values.js';

const events = [
  'pre-install',
  'post-install',
  'pre-upgrade',
  'post-upgrade',
  'pre-delete',
  'post-delete',
  'pre-rollback',
  'post-rollback',
  'test',
] as const;
const deletes = ['before-hook-creation', 'hook-succeeded', 'hook-failed'] as const;
const logs = ['hook-succeeded', 'hook-failed'] as const;

/** Helm 4 lifecycle event (legacy crd-install and test-success aliases excluded). */
export type HookEvent = (typeof events)[number];
/** Helm 4 deletion policy. Hook resources are not managed as ordinary release resources. */
export type HookDeletePolicy = (typeof deletes)[number];
/** Copy Job or Pod logs to the Helm client; does not retain logs in a store. */
export type HookOutputLogPolicy = (typeof logs)[number];

/** Explicit lifecycle metadata for an existing typed Kubernetes resource. */
export interface HookOptions {
  readonly events: readonly [HookEvent, ...HookEvent[]];
  /** Signed 32-bit integer, default zero; lower weights execute first. */
  readonly weight?: number;
  /** Default: before-hook-creation. Explicit nonempty policies replace the default. */
  readonly deletePolicies?: readonly [HookDeletePolicy, ...HookDeletePolicy[]];
  /** Optional output policies, only for Job or Pod hooks. */
  readonly outputLogPolicies?: readonly [HookOutputLogPolicy, ...HookOutputLogPolicy[]];
}

const annotations = [
  'helm.sh/hook',
  'helm.sh/hook-weight',
  'helm.sh/hook-delete-policy',
  'helm.sh/hook-output-log-policy',
] as const;
const registrations = new WeakMap<ApiObject, Readonly<Record<string, string>>>();

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function record(input: unknown): Record<string, unknown> {
  if (
    typeof input !== 'object' ||
    input === null ||
    types.isProxy(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    if (
      typeof key !== 'string' ||
      !['events', 'weight', 'deletePolicies', 'outputLogPolicies'].includes(key)
    )
      invalid();
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    result[key] = descriptor.value;
  }
  return result;
}

function selection<T extends string>(input: unknown, allowed: readonly T[]): readonly T[] {
  if (
    !Array.isArray(input) ||
    types.isProxy(input) ||
    Object.getPrototypeOf(input) !== Array.prototype ||
    input.length < 1 ||
    input.length > allowed.length ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    invalid();
  const selected = new Set<T>();
  for (let index = 0; index < input.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(input, String(index));
    if (
      !slot?.enumerable ||
      !Object.hasOwn(slot, 'value') ||
      !allowed.includes(slot.value as T) ||
      selected.has(slot.value as T)
    )
      invalid();
    selected.add(slot.value as T);
  }
  // Event/policy sets have no ordering semantics. Use a stable canonical order.
  return allowed.filter((value) => selected.has(value));
}

function jobOrPod(apiVersion: unknown, kind: unknown): boolean {
  return (apiVersion === 'batch/v1' && kind === 'Job') || (apiVersion === 'v1' && kind === 'Pod');
}

/**
 * Register lifecycle annotations on an existing resource by identity.
 * No mutation of the cdk8s tree or creation of resources; compilation still
 * requires normal typed admission. Helm performs hook execution, not Timonel.
 */
export function registerHook(resource: ApiObject, options: HookOptions): void {
  if (
    typeof resource !== 'object' ||
    resource === null ||
    types.isProxy(resource) ||
    !(resource instanceof ApiObject) ||
    !ApiObject.isApiObject(resource) ||
    registrations.has(resource)
  )
    invalid();
  const data = record(options);
  const selected = selection(data.events, events);
  const weight = data.weight === undefined ? 0 : data.weight;
  if (
    typeof weight !== 'number' ||
    !Number.isInteger(weight) ||
    weight < -2147483648 ||
    weight > 2147483647
  )
    invalid();
  const deletion =
    data.deletePolicies === undefined
      ? ['before-hook-creation']
      : selection(data.deletePolicies, deletes);
  const output =
    data.outputLogPolicies === undefined ? [] : selection(data.outputLogPolicies, logs);
  if (
    resource.kind === 'CustomResourceDefinition' ||
    ((selected.includes('test') || output.length > 0) &&
      !jobOrPod(resource.apiVersion, resource.kind))
  )
    invalid();
  registrations.set(
    resource,
    Object.freeze({
      'helm.sh/hook': selected.join(','),
      'helm.sh/hook-weight': String(weight),
      'helm.sh/hook-delete-policy': deletion.join(','),
      ...(output.length ? { 'helm.sh/hook-output-log-policy': output.join(',') } : {}),
    }),
  );
}

/** @internal Validate and lower lifecycle metadata only after typed resource admission. */
export function applyHookAnnotations(source: ApiObject, resource: ChartValues): ChartValues {
  const metadata = snapshotMapping(resource.metadata);
  const existing =
    metadata.annotations === undefined ? Object.freeze({}) : snapshotMapping(metadata.annotations);
  // Native authors must use registerHook; opaque imported chart bytes are not modified.
  if (annotations.some((name) => Object.hasOwn(existing, name))) invalid();
  const hook = registrations.get(source);
  if (hook === undefined) return resource;
  if (
    resource.kind === 'CustomResourceDefinition' ||
    ((hook['helm.sh/hook']?.split(',').includes('test') ||
      Object.hasOwn(hook, 'helm.sh/hook-output-log-policy')) &&
      !jobOrPod(resource.apiVersion, resource.kind))
  )
    invalid();
  return Object.freeze({
    ...resource,
    metadata: Object.freeze({
      ...metadata,
      annotations: Object.freeze({ ...existing, ...hook }),
    }),
  });
}

/** Explicit Helm test policy for a typed Job or Pod. */
export type HelmTestOptions = Omit<HookOptions, 'events'>;

/** Register an existing Job or Pod for helm test, without running it at compilation. */
export function registerHelmTest(resource: KubeJob | KubePod, options: HelmTestOptions = {}): void {
  const data = record(options);
  if (Object.hasOwn(data, 'events')) invalid();
  // registerHook owns the only lifecycle admission and snapshots descriptors.
  registerHook(resource, { ...data, events: ['test'] } as HookOptions);
}

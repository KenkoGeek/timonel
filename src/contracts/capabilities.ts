import { types } from 'node:util';
import { parse } from 'semver';
import { digestCanonical, type ContentDigest } from '../compiler/digest.js';
import { HELM_VERSION, HELM_COMMIT } from '../integrations/helm/certification.js';
import { TimonelError } from './diagnostics.js';

/** Explicit client-only Helm rendering assumptions, not observed cluster discovery. */
export interface CapabilityOptions {
  /** Kubernetes version, with optional leading v and SemVer vendor suffix. */
  readonly kubeVersion: string;
  /** Additional API version or API version/kind entries beyond Helm's built-in set. */
  readonly apiVersions?: readonly string[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function checkOptions(options: CapabilityOptions): void {
  if (typeof options !== 'object' || options === null || types.isProxy(options)) invalid();
  const prototype: unknown = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  for (const key of Reflect.ownKeys(options)) {
    if (key !== 'kubeVersion' && key !== 'apiVersions') invalid();
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  }
  if (!Object.hasOwn(options, 'kubeVersion')) invalid();
}

function version(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 || /[^a-zA-Z0-9.+-]/.test(value)) invalid();
  const parsed = parse(value);
  if (parsed === null || parsed.major !== 1) invalid();
  const prefixed = value.startsWith('v') ? value : 'v' + value;
  if (!/^v1\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:[-+].+)?$/.test(prefixed)) invalid();
  return prefixed;
}

function validGroup(group: string): boolean {
  return (
    group.length <= 253 &&
    group
      .split('.')
      .every((label) => label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
  );
}

function validApi(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || /[^a-zA-Z0-9./-]/.test(value))
    return false;
  const parts = value.split('/');
  const apiVersion = (part: string | undefined): boolean =>
    part !== undefined && /^v[0-9]+(?:(?:alpha|beta)[0-9]+)?$/.test(part);
  const kind = (part: string | undefined): boolean =>
    part !== undefined && /^[A-Za-z][A-Za-z0-9]*$/.test(part);
  const first = parts[0];
  if (first === undefined) return false;
  if (parts.length === 1) return apiVersion(first);
  if (parts.length === 2)
    return (apiVersion(first) && kind(parts[1])) || (validGroup(first) && apiVersion(parts[1]));
  return parts.length === 3 && validGroup(first) && apiVersion(parts[1]) && kind(parts[2]);
}

function snapshotApis(input: readonly string[]): readonly string[] {
  if (
    types.isProxy(input) ||
    !Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Array.prototype ||
    input.length > 4096 ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    invalid();
  const seen = new Set<string>();
  for (let i = 0; i < input.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    const value: unknown = descriptor.value;
    if (!validApi(value)) invalid();
    seen.add(value);
  }
  return Object.freeze(Array.from(seen).sort());
}

/**
 * Immutable rendering profile bound to the certified Helm release.
 * @remarks The API list augments Helm's built-in versions, not an exhaustive
 * cluster inventory. No server discovery or compatibility guarantee is implied.
 * This is a closed value contract, not an extensible base class.
 */
export class CapabilityProfile {
  readonly #validated = true;
  readonly #args: readonly string[];
  /** Kubernetes version passed to Helm without discarding vendor suffixes. */
  readonly kubeVersion: string;
  /** Explicit additional API versions, deduplicated and sorted. */
  readonly apiVersions: readonly string[];
  /** Pinned Helm version. Binary integrity is verified separately by HelmEngine. */
  readonly helmVersion = HELM_VERSION;
  /** Official source revision of the pinned Helm release. */
  readonly helmCommit = HELM_COMMIT;
  /** SHA-256 of the versioned canonical rendering assumptions. */
  readonly fingerprint: ContentDigest;

  /**
   * Create a profile without contacting a cluster or executing Helm.
   * @param options - Explicit Kubernetes version and optional additional APIs.
   * @throws TimonelError for malformed versions, non-data options or subclass construction.
   */
  constructor(options: CapabilityOptions) {
    if (new.target !== CapabilityProfile) invalid();
    checkOptions(options);
    this.kubeVersion = version(options.kubeVersion);
    this.apiVersions = snapshotApis(
      Object.hasOwn(options, 'apiVersions') && options.apiVersions !== undefined
        ? options.apiVersions
        : [],
    );
    this.fingerprint = digestCanonical({
      schemaVersion: 1,
      mode: 'helm-client-defaults-plus-additions',
      helmVersion: this.helmVersion,
      helmCommit: this.helmCommit,
      kubeVersion: this.kubeVersion,
      apiVersions: this.apiVersions,
    });
    this.#args = Object.freeze([
      '--kube-version',
      this.kubeVersion,
      ...this.apiVersions.flatMap((value) => ['--api-versions', value]),
    ]);
    Object.freeze(this);
  }

  /**
   * Check the private construction brand without invoking caller-defined accessors.
   * @param value - Candidate profile.
   * @returns Whether the value is an actual constructed profile.
   */
  static is(value: unknown): value is CapabilityProfile {
    return (
      typeof value === 'object' &&
      value !== null &&
      !types.isProxy(value) &&
      Object.getPrototypeOf(value) === CapabilityProfile.prototype &&
      #validated in value &&
      value.#validated
    );
  }

  /**
   * Produce explicit capability flags for a trusted client-only Helm template adapter.
   * @returns Immutable argument vector, not a shell command.
   * @remarks Does not execute Helm. Do not use for server-side rendering.
   */
  templateArgs(): readonly string[] {
    if (!CapabilityProfile.is(this)) invalid();
    return this.#args;
  }
}

// A certified profile must not acquire new behavior through prototype mutation.
Object.freeze(CapabilityProfile.prototype);
Object.freeze(CapabilityProfile);

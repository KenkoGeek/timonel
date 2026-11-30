import { types } from 'node:util';
import { isAbsolute } from 'node:path';
import { ChartDefinition } from '../contracts/chart.js';
import { CapabilityProfile } from '../contracts/capabilities.js';
import { snapshotValues } from '../contracts/chart-values.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { buildArtifact, type BuildArtifactManifest } from './artifact.js';
import { registerArtifact, resolveRegistry } from './artifact-registry.js';
import { isContentDigest, type ContentDigest } from './digest.js';
import { type CompileOptions } from './index.js';
import { snapshotComponents } from './native-resources.js';
import { withOfflineImports } from '../importer/acquisition-policy.js';

/** Typed result of a trusted project entry for the selected environment. */
export interface RigDefinition extends CompileOptions {
  /** Root chart definition, including already pinned imported dependencies. */
  readonly chart: ChartDefinition;
}

/** Trusted project entry; resolves the explicit environment without implicit network acquisition. */
export type RigProject = (environment: string) => RigDefinition | Promise<RigDefinition>;

/** Local registration options; the destination must be an existing project directory. */
export interface RigOptions {
  /** Absolute trusted project root. */
  readonly project: string;
  /** Project-relative existing registry directory. */
  readonly directory: string;
  /** Optional externally reviewed expected capability fingerprint. */
  readonly expectedFingerprint?: ContentDigest;
}

/** Registered artifact identity and project-relative locations. */
export interface RigResult {
  /** Immutable versioned build manifest. */
  readonly manifest: BuildArtifactManifest;
  /** Project-relative content-addressed artifact directory. */
  readonly artifactPath: string;
  /** Project-relative compiled chart directory. */
  readonly chartPath: string;
  /** True only after an existing registration was verified byte-for-byte. */
  readonly reused: boolean;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function data(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) invalid();
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid();
  const entries: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalid();
    const slot = Object.getOwnPropertyDescriptor(value, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    entries.push([key, slot.value]);
  }
  return Object.fromEntries(entries);
}

/** @internal Validate the runtime boundary of a dynamically loaded project entry. */
export function readRigDefinition(value: unknown): RigDefinition {
  const input = data(value, ['chart', 'capabilities', 'overlay', 'components', 'helmExecutable']);
  const { chart, capabilities, overlay, components, helmExecutable } = input;
  if (
    !Object.hasOwn(input, 'chart') ||
    !Object.hasOwn(input, 'capabilities') ||
    !ChartDefinition.is(chart) ||
    !CapabilityProfile.is(capabilities) ||
    (helmExecutable !== undefined &&
      (typeof helmExecutable !== 'string' ||
        !isAbsolute(helmExecutable) ||
        helmExecutable.includes('\0')))
  )
    invalid();
  return Object.freeze({
    chart,
    capabilities,
    ...(helmExecutable === undefined ? {} : { helmExecutable }),
    ...(!Object.hasOwn(input, 'overlay') || overlay === undefined
      ? {}
      : { overlay: snapshotValues(overlay) }),
    ...(!Object.hasOwn(input, 'components') || components === undefined
      ? {}
      : { components: snapshotComponents(components) }),
  });
}

/**
 * Compile and register a content-addressed artifact locally.
 * @param chart - Validated root chart with optional verified opaque imports.
 * @param compileOptions - Explicit capability profile, authored overlay and native components.
 * @param options - Trusted project, existing registry directory and optional fingerprint pin.
 * @returns Registration paths, immutable manifest and whether a verified artifact was reused.
 * @throws TimonelError on invalid input, fingerprint drift, unsafe or corrupt
 * registration, conflicting writer, or failed publication.
 * @remarks No compiler-driven network acquisition or cluster access.
 * Explicit effective values validation may execute certified
 * Helm against a temporary metadata projection before registration.
 * Standard importChart calls remain cache-only during synthesis. The caller
 * controls the project tree and excludes hostile concurrent filesystem mutation.
 * The complete directory becomes visible through one rename; no overwrite or repair.
 * This is not a crash-durable filesystem transaction. Stale reservations after
 * process termination require manual inspection. Caller-owned construct trees must
 * remain stable until the registration settles; port binding resolution is separate.
 */
export async function rigChart(
  chart: ChartDefinition,
  compileOptions: CompileOptions,
  options: RigOptions,
): Promise<RigResult> {
  const input = data(options, ['project', 'directory', 'expectedFingerprint']);
  const { project, directory, expectedFingerprint } = input;
  if (
    !Object.hasOwn(input, 'project') ||
    !Object.hasOwn(input, 'directory') ||
    typeof project !== 'string' ||
    typeof directory !== 'string' ||
    (Object.hasOwn(input, 'expectedFingerprint') &&
      expectedFingerprint !== undefined &&
      !isContentDigest(expectedFingerprint))
  )
    invalid();
  const compileInput = data(compileOptions, [
    'capabilities',
    'overlay',
    'components',
    'helmExecutable',
  ]);
  const definition = readRigDefinition({ ...compileInput, chart });
  const { chart: root, ...snapshot } = definition;
  const profile = definition.capabilities;
  if (expectedFingerprint !== undefined && expectedFingerprint !== profile.fingerprint)
    throw new TimonelError('ARTIFACT_FINGERPRINT_MISMATCH');
  const registry = await resolveRegistry(project, directory);
  const artifact = await withOfflineImports(() => buildArtifact(root, snapshot));
  const recordedProfile = new CapabilityProfile(artifact.manifest.capabilities);
  if (
    recordedProfile.fingerprint !== artifact.manifest.capabilityFingerprint ||
    recordedProfile.fingerprint !== profile.fingerprint
  )
    throw new TimonelError('ARTIFACT_FINGERPRINT_MISMATCH');
  if ((await resolveRegistry(project, directory)) !== registry)
    throw new TimonelError('ARTIFACT_REGISTRY_MISMATCH');
  const registration = await registerArtifact(registry, artifact);
  const artifactPath = directory + '/' + registration.digest.slice(7);
  return Object.freeze({
    manifest: artifact.manifest,
    artifactPath,
    chartPath: artifactPath + '/chart',
    reused: registration.reused,
  });
}

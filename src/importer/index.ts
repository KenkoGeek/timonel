import { isAbsolute } from 'node:path';
import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import { isContentDigest, type ContentDigest } from '../compiler/digest.js';
import { ChartLock } from '../registry/lock.js';
import { ChartCache } from '../registry/cache.js';
import { ValueSchema } from '../type-system/schema.js';
import { generateValuesTypes, type GeneratedValuesTypes } from '../type-system/generator.js';
import { HelmEngine } from '../integrations/helm/engine.js';
import { acquireLocalChart, acquireRemoteChart } from '../integrations/helm/acquire.js';
import { discoverRemoteSource } from '../integrations/helm/discovery.js';
import type { RemoteTransportOptions } from '../integrations/helm/transport.js';
import { snapshotSource, type ChartSource } from './source.js';
import { assertAcquisitionAllowed } from './acquisition-policy.js';
import { createImportedChart, ImportedChart } from './imported-chart.js';
export { ImportedChart } from './imported-chart.js';

/** Offline replay of a previously verified content lock, without a Helm executable. */
export interface CachedChartSource {
  readonly kind: 'cached';
  readonly lockDigest: ContentDigest;
}

/** Explicit cache and acquisition configuration; no implicit origin lookup. */
export interface ImportChartOptions {
  /** Existing absolute private cache directory. */
  readonly cacheRoot: string;
  /** Absolute path to the certified Helm binary, required for fresh acquisition. */
  readonly helmExecutable?: string;
  /** Existing absolute project root, required for local acquisition only. */
  readonly projectRoot?: string;
  /** Explicit network authorization and origin-bound credentials for remote sources only. */
  readonly remote?: RemoteTransportOptions;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function plain(value: unknown, keys: readonly string[]): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !types.isProxy(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Reflect.ownKeys(value).every((key) => {
      if (typeof key !== 'string' || !keys.includes(key)) return false;
      const slot = Object.getOwnPropertyDescriptor(value, key);
      return slot?.enumerable === true && Object.hasOwn(slot, 'value');
    })
  );
}
function absolute(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value);
}
function optionsSnapshot(options: ImportChartOptions): ImportChartOptions {
  if (
    !plain(options, ['cacheRoot', 'helmExecutable', 'projectRoot', 'remote']) ||
    !absolute(options.cacheRoot) ||
    (options.helmExecutable !== undefined && !absolute(options.helmExecutable)) ||
    (options.projectRoot !== undefined && !absolute(options.projectRoot))
  )
    invalid();
  const remote = options.remote;
  if (remote === undefined) return Object.freeze({ ...options });
  if (
    !plain(remote, ['allowNetwork', 'credentials', 'ca', 'timeoutMs']) ||
    typeof remote.allowNetwork !== 'boolean'
  )
    invalid();
  if (
    remote.credentials !== undefined &&
    !plain(remote.credentials, ['origin', 'username', 'password', 'token'])
  )
    invalid();
  const snapshot = Object.freeze({
    ...remote,
    ...(remote.credentials === undefined
      ? {}
      : { credentials: Object.freeze({ ...remote.credentials }) }),
  });
  return Object.freeze({ ...options, remote: snapshot });
}

async function openImportedChart(cache: ChartCache, digest: ContentDigest): Promise<ImportedChart> {
  return createImportedChart(await cache.get(digest));
}

/**
 * Acquire, verify and cache an imported chart, or replay its exact cached lock.
 * @param source - Local, repository, OCI or explicit cached-lock reference.
 * @param options - Explicit acquisition and storage boundaries.
 * @returns Verified imported chart and schema coverage diagnostics.
 * @throws TimonelError on unsafe, unavailable or inconsistent chart evidence.
 * @remarks Remote lookup is opt-in; cached replay never accesses the origin.
 * A missing dependency blocks import. A missing schema yields incomplete coverage.
 */
export async function importChart(
  source: ChartSource | CachedChartSource,
  options: ImportChartOptions,
): Promise<ImportedChart> {
  const config = optionsSnapshot(options);
  const cache = new ChartCache(config.cacheRoot);
  if (plain(source, ['kind', 'lockDigest']) && source.kind === 'cached') {
    if (
      !isContentDigest(source.lockDigest) ||
      config.helmExecutable !== undefined ||
      config.projectRoot !== undefined ||
      config.remote !== undefined
    )
      invalid();
    return openImportedChart(cache, source.lockDigest);
  }
  if (source === null || typeof source !== 'object' || types.isProxy(source)) invalid();
  // Validate source descriptors before reading its discriminant.
  if (
    !plain(source, [
      'kind',
      'path',
      'name',
      'repository',
      'reference',
      'version',
      'digest',
      'manifestDigest',
    ])
  )
    invalid();
  if (source.kind === 'cached') invalid();
  const ref = snapshotSource(source);
  assertAcquisitionAllowed();
  if (config.helmExecutable === undefined) invalid();
  if (ref.kind === 'local') {
    if (config.projectRoot === undefined || config.remote !== undefined) invalid();
  } else {
    if (config.projectRoot !== undefined) invalid();
    if (config.remote?.allowNetwork !== true)
      throw new TimonelError('CHART_NETWORK_NOT_AUTHORIZED');
  }
  const engine = await HelmEngine.verify(config.helmExecutable);
  const acquired =
    ref.kind === 'local'
      ? await acquireLocalChart(engine, config.projectRoot ?? invalid(), ref)
      : await (async () => {
          const remote = config.remote ?? invalid();
          const resolved = await discoverRemoteSource(ref, remote);
          return acquireRemoteChart(engine, resolved, remote);
        })();
  const bytes = acquired.readArchive();
  const manifest = acquired.readManifest();
  const lock = await ChartLock.create(acquired.source, bytes, manifest);
  // Reject malformed schemas before publishing a reusable lock.
  ValueSchema.read(acquired.chart.files.find((file) => file.path === 'values.schema.json')?.read());
  await cache.put(lock, bytes, manifest);
  return openImportedChart(cache, lock.digest);
}

/**
 * Generate the deterministic declarations for a verified imported chart.
 * @param chart - Branded import result.
 * @returns Generated source, SHA-256 and explicit coverage evidence.
 */
export function generateTypes(chart: ImportedChart): GeneratedValuesTypes {
  if (!ImportedChart.is(chart)) invalid();
  return generateValuesTypes(chart.schema);
}

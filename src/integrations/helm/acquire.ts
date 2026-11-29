import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertHelmIdentity } from './catalog.js';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import { sha256 } from '../../compiler/digest.js';
import { ARCHIVE_LIMITS, readChartArchive, type ReadChartArchive } from '../../importer/archive.js';
import {
  readBoundedFile,
  resolveLocalSource,
  snapshotLocalDirectory,
} from '../../importer/local.js';
import {
  ResolvedChartSource,
  snapshotSource,
  type LocalChartSource,
} from '../../importer/source.js';
import { HelmEngine } from './engine.js';

import { ChartTransport, type RemoteTransportOptions } from './transport.js';
import {
  fetchPinnedRepository,
  fetchPinnedOci,
  verifyOciManifest,
  MANIFEST_LIMIT,
} from './catalog.js';

/** Remote acquisition configuration, with optional previously observed OCI evidence. */
export interface RemoteAcquisition extends RemoteTransportOptions {
  /** Optional original manifest bytes; live origin evidence is always fetched again. */
  readonly manifest?: Uint8Array;
}

export { verifyOciManifest } from './catalog.js';
export type { AcquisitionCredentials } from './transport.js';

/** Accepted chart with verified source metadata and original archive bytes. */
export class AcquiredChart {
  readonly #archive: Buffer;
  readonly #manifest: Buffer | undefined;
  readonly source: ResolvedChartSource;
  readonly chart: ReadChartArchive;

  private constructor(
    source: ResolvedChartSource,
    chart: ReadChartArchive,
    bytes: Buffer,
    manifest: Buffer | undefined,
  ) {
    this.source = source;
    this.chart = chart;
    this.#archive = Buffer.from(bytes);
    this.#manifest = manifest === undefined ? undefined : Buffer.from(manifest);
    Object.freeze(this);
  }

  /** Validate original archive bytes and identity before returning a usable chart. */
  static async verify(
    source: ResolvedChartSource,
    bytes: Buffer,
    manifest?: Uint8Array,
  ): Promise<AcquiredChart> {
    if (!ResolvedChartSource.is(source)) throw new TimonelError('INVALID_INPUT');
    if (types.isProxy(bytes) || !Buffer.isBuffer(bytes)) invalid();
    if (bytes.length > ARCHIVE_LIMITS.compressedBytes)
      throw new TimonelError('CHART_ARCHIVE_LIMIT');
    const snapshot = Buffer.from(bytes);
    if (
      manifest !== undefined &&
      (types.isProxy(manifest) ||
        !types.isUint8Array(manifest) ||
        manifest.byteLength > MANIFEST_LIMIT)
    )
      invalid();
    const manifestSnapshot = manifest === undefined ? undefined : Buffer.from(manifest);
    source.verify(snapshot, manifestSnapshot);
    if (source.source.kind === 'oci') {
      if (
        manifestSnapshot === undefined ||
        verifyOciManifest(source, manifestSnapshot) !== snapshot.length
      )
        failed();
    }
    const chart = await readChartArchive(snapshot, source.digest);
    if (chart.name !== source.name || chart.version !== source.version)
      throw new TimonelError('CHART_ACQUISITION_FAILED');
    return new AcquiredChart(source, chart, snapshot, manifestSnapshot);
  }

  /** Defensive copy for content-addressed storage; never serialized implicitly. */
  readArchive(): Uint8Array {
    return Buffer.from(this.#archive);
  }

  /** Defensive copy of the exact original OCI manifest, when applicable. */
  readManifest(): Uint8Array | undefined {
    return this.#manifest === undefined ? undefined : Buffer.from(this.#manifest);
  }

  /** Safe metadata only, without archive contents or credentials. */
  toJSON(): object {
    return { source: this.source };
  }
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function failed(): never {
  throw new TimonelError('CHART_ACQUISITION_FAILED');
}

async function workspace<T>(
  action: (dir: string, env: Readonly<Record<string, string>>, output: string) => Promise<T>,
): Promise<T> {
  let directory: string;
  try {
    directory = await mkdtemp(join(tmpdir(), 'timonel-acquire-'));
  } catch {
    return failed();
  }
  let result: T;
  try {
    const output = join(directory, 'output');
    await mkdir(output, { mode: 0o700 });
    const env = {
      HOME: directory,
      USERPROFILE: directory,
      DOCKER_CONFIG: join(directory, 'docker'),
      XDG_CACHE_HOME: join(directory, 'cache'),
      XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_DATA_HOME: join(directory, 'data'),
      HELM_CACHE_HOME: join(directory, 'helm-cache'),
      HELM_CONFIG_HOME: join(directory, 'helm-config'),
      HELM_DATA_HOME: join(directory, 'helm-data'),
      HELM_PLUGINS: join(directory, 'plugins'),
      KUBECONFIG: join(directory, 'no-kubeconfig'),
      HELM_NO_PLUGINS: '1',
    };
    result = await action(directory, env, output);
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch {
      throw new TimonelError('INCOMPLETE_EVIDENCE');
    }
    throw error instanceof TimonelError ? error : new TimonelError('CHART_ACQUISITION_FAILED');
  }
  try {
    await rm(directory, { recursive: true, force: true });
  } catch {
    throw new TimonelError('INCOMPLETE_EVIDENCE');
  }
  return result;
}

async function outputArchive(directory: string): Promise<Buffer> {
  const files = await readdir(directory);
  if (files.length !== 1 || !files[0]?.endsWith('.tgz')) failed();
  return readBoundedFile(join(directory, files[0]), ARCHIVE_LIMITS.compressedBytes);
}

/** Compare the exact admitted archive metadata against Helm's own reader. */
async function checkHelmArchive(
  engine: HelmEngine,
  acquired: AcquiredChart,
  dir: string,
  env: Readonly<Record<string, string>>,
): Promise<AcquiredChart> {
  const path = join(dir, 'admitted.tgz');
  await writeFile(path, acquired.readArchive(), { mode: 0o600, flag: 'wx' });
  const result = await engine.run({
    args: ['show', 'chart', path, '--color=never'],
    cwd: dir,
    env,
    timeoutMs: 30_000,
    maxBufferBytes: 1024 * 1024,
  });
  assertHelmIdentity(result.stdout, acquired.source);
  return acquired;
}

/** Acquire a local archive or a checked directory, entirely offline. */
export async function acquireLocalChart(
  engine: HelmEngine,
  root: string,
  source: LocalChartSource,
): Promise<AcquiredChart> {
  const ref = snapshotSource(source);
  if (ref.kind !== 'local') invalid();
  return workspace(async (dir, env, output) => {
    const path = await resolveLocalSource(root, ref.path);
    const info = await lstat(path);
    let bytes: Buffer;
    if (info.isDirectory()) {
      const staged = join(dir, 'chart');
      await snapshotLocalDirectory(path, staged);
      await engine.run({
        args: ['package', staged, '--destination', output, '--color=never'],
        cwd: dir,
        env,
        timeoutMs: 30_000,
        maxBufferBytes: 1024 * 1024,
      });
      bytes = await outputArchive(output);
    } else {
      bytes = await readBoundedFile(path, ARCHIVE_LIMITS.compressedBytes);
    }
    const digest = sha256(bytes);
    if (ref.digest !== undefined && ref.digest !== digest)
      throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
    const chart = await readChartArchive(bytes, digest);
    const resolved = ResolvedChartSource.resolve(ref, [
      { name: chart.name, version: chart.version, digest },
    ]);
    return checkHelmArchive(engine, await AcquiredChart.verify(resolved, bytes), dir, env);
  });
}

/**
 * Acquire pinned remote bytes through the bounded HTTPS transport and admit
 * them before passing a local archive to the certified Helm engine.
 * @remarks No Helm network calls, credential files, redirects or implicit
 * fallback to another version. The caller explicitly authorizes the origin.
 */
export async function acquireRemoteChart(
  engine: HelmEngine,
  source: ResolvedChartSource,
  options: RemoteAcquisition,
): Promise<AcquiredChart> {
  if (!ResolvedChartSource.is(source) || source.source.kind === 'local') invalid();
  const ref = source.source;
  const origin =
    ref.kind === 'repository'
      ? new URL(ref.repository).origin
      : new URL(ref.reference.replace(/^oci:/, 'https:')).origin;
  const transport = new ChartTransport(origin, options);
  let evidence: Buffer | undefined;
  if (options.manifest !== undefined) {
    if (
      ref.kind !== 'oci' ||
      types.isProxy(options.manifest) ||
      !types.isUint8Array(options.manifest) ||
      options.manifest.byteLength > MANIFEST_LIMIT
    )
      invalid();
    evidence = Buffer.from(options.manifest);
    verifyOciManifest(source, evidence);
  }
  const acquired =
    ref.kind === 'repository'
      ? await AcquiredChart.verify(source, await fetchPinnedRepository(transport, source))
      : await (async () => {
          const result = await fetchPinnedOci(transport, source);
          if (evidence !== undefined && !evidence.equals(result.manifest)) failed();
          return AcquiredChart.verify(source, result.archive, result.manifest);
        })();
  return workspace((dir, env) => checkHelmArchive(engine, acquired, dir, env));
}

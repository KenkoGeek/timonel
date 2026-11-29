import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import {
  sha256,
  isContentDigest,
  verifyDigest,
  type ContentDigest,
} from '../../compiler/digest.js';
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

const OCI_MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const OCI_CONFIG = 'application/vnd.cncf.helm.config.v1+json';
const OCI_LAYER = 'application/vnd.cncf.helm.chart.content.v1.tar+gzip';
const OCI_PROVENANCE = 'application/vnd.cncf.helm.chart.provenance.v1.prov';
const MANIFEST_LIMIT = 256 * 1024;

/** Origin-bound credentials supplied by a trusted application, never a source reference. */
export interface AcquisitionCredentials {
  readonly origin: string;
  readonly username: string;
  readonly password: string;
}

/** Internal acquisition options; access to remote origins is explicitly enabled. */
export interface RemoteAcquisition {
  readonly allowNetwork: boolean;
  readonly credentials?: AcquisitionCredentials;
  /** Exact original OCI manifest bytes from an origin-scoped catalog. */
  readonly manifest?: Uint8Array;
}

/** Accepted chart with verified source metadata and original archive bytes. */
export class AcquiredChart {
  readonly #archive: Buffer;
  readonly source: ResolvedChartSource;
  readonly chart: ReadChartArchive;

  private constructor(source: ResolvedChartSource, chart: ReadChartArchive, bytes: Buffer) {
    this.source = source;
    this.chart = chart;
    this.#archive = Buffer.from(bytes);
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
    return new AcquiredChart(source, chart, snapshot);
  }

  /** Defensive copy for content-addressed storage; never serialized implicitly. */
  readArchive(): Uint8Array {
    return Buffer.from(this.#archive);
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

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function descriptor(value: unknown, media: string): { digest: ContentDigest; size: number } {
  if (
    !object(value) ||
    value.mediaType !== media ||
    !isContentDigest(value.digest) ||
    typeof value.size !== 'number' ||
    !Number.isSafeInteger(value.size) ||
    value.size < 0 ||
    value.urls !== undefined ||
    value.data !== undefined
  )
    failed();
  return { digest: value.digest, size: value.size };
}

/** Verify the OCI manifest digest and bind the chart layer descriptor to the archive pin. */
export function verifyOciManifest(source: ResolvedChartSource, manifest: Uint8Array): number {
  if (
    !ResolvedChartSource.is(source) ||
    source.source.kind !== 'oci' ||
    source.manifestDigest === undefined ||
    types.isProxy(manifest) ||
    !types.isUint8Array(manifest) ||
    manifest.byteLength > MANIFEST_LIMIT
  )
    invalid();
  if (!verifyDigest(manifest, source.manifestDigest))
    throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifest));
  } catch {
    return failed();
  }
  if (
    !object(document) ||
    document.schemaVersion !== 2 ||
    document.mediaType !== OCI_MANIFEST ||
    !Array.isArray(document.layers) ||
    document.layers.length < 1 ||
    document.layers.length > 2
  )
    failed();
  const config = descriptor(document.config, OCI_CONFIG);
  if (config.size > MANIFEST_LIMIT) failed();
  let layer: { digest: ContentDigest; size: number } | undefined;
  let provenance = false;
  for (const item of document.layers) {
    if (!object(item)) failed();
    if (item.mediaType === OCI_LAYER && !layer) layer = descriptor(item, OCI_LAYER);
    else if (item.mediaType === OCI_PROVENANCE && !provenance) {
      if (descriptor(item, OCI_PROVENANCE).size > MANIFEST_LIMIT) failed();
      provenance = true;
    } else failed();
  }
  if (!layer || layer.digest !== source.digest || layer.size > ARCHIVE_LIMITS.compressedBytes)
    failed();
  return layer.size;
}

function credentialFor(
  origin: string,
  supplied: AcquisitionCredentials | undefined,
): AcquisitionCredentials | undefined {
  if (supplied === undefined) return undefined;
  if (
    typeof supplied !== 'object' ||
    supplied === null ||
    supplied.origin !== origin ||
    typeof supplied.username !== 'string' ||
    typeof supplied.password !== 'string' ||
    !supplied.username ||
    !supplied.password ||
    supplied.username.includes(':') ||
    supplied.username.length > 4096 ||
    supplied.password.length > 4096 ||
    [supplied.username, supplied.password].some((value) =>
      [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
    )
  )
    invalid();
  return { origin, username: supplied.username, password: supplied.password };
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
    return AcquiredChart.verify(resolved, bytes);
  });
}

/**
 * Acquire a pinned repository or OCI chart through the certified Helm engine.
 * @remarks Catalog resolution precedes this operation. No --untar, arbitrary
 * flags, inherited credential stores, or credentials in argv. The private
 * workspace is destroyed on success and failure. Transfer limits apply to
 * admitted files; Helm's internal remote download allocation is not sandboxed.
 */
export async function acquireRemoteChart(
  engine: HelmEngine,
  source: ResolvedChartSource,
  options: RemoteAcquisition,
): Promise<AcquiredChart> {
  if (!ResolvedChartSource.is(source) || source.source.kind === 'local') invalid();
  if (options.allowNetwork !== true) throw new TimonelError('CHART_NETWORK_NOT_AUTHORIZED');
  const ref = source.source;
  const origin =
    ref.kind === 'repository'
      ? new URL(ref.repository).origin
      : new URL(ref.reference.replace(/^oci:/, 'https:')).origin;
  const credentials = credentialFor(origin, options.credentials);
  let manifest: Uint8Array | undefined;
  let layerSize: number | undefined;
  if (ref.kind === 'oci') {
    if (
      options.manifest === undefined ||
      types.isProxy(options.manifest) ||
      !types.isUint8Array(options.manifest) ||
      options.manifest.byteLength > MANIFEST_LIMIT
    )
      invalid();
    manifest = Buffer.from(options.manifest);
    layerSize = verifyOciManifest(source, manifest);
  } else if (options.manifest !== undefined) invalid();
  return workspace(async (dir, env, output) => {
    const repoConfig = join(dir, 'repositories.yaml');
    const repoCache = join(dir, 'repository-cache');
    const registryConfig = join(dir, 'registry.json');
    const contentCache = join(dir, 'content-cache');
    const common = [
      '--repository-config',
      repoConfig,
      '--repository-cache',
      repoCache,
      '--registry-config',
      registryConfig,
      '--content-cache',
      contentCache,
      '--color=never',
    ];
    const run = (args: readonly string[]) =>
      engine.run({
        args: [...args, ...common],
        cwd: dir,
        env,
        timeoutMs: 30_000,
        maxBufferBytes: 1024 * 1024,
      });
    await writeFile(
      registryConfig,
      JSON.stringify({
        auths:
          ref.kind === 'oci' && credentials
            ? {
                [new URL(origin).host]: {
                  auth: Buffer.from(credentials.username + ':' + credentials.password).toString(
                    'base64',
                  ),
                },
              }
            : {},
      }),
      { mode: 0o600, flag: 'wx' },
    );
    await writeFile(
      repoConfig,
      stringify({
        apiVersion: 'v1',
        repositories:
          ref.kind === 'repository'
            ? [
                {
                  name: 'timonel-source',
                  url: ref.repository,
                  pass_credentials_all: false,
                  insecure_skip_tls_verify: false,
                  ...(credentials
                    ? { username: credentials.username, password: credentials.password }
                    : {}),
                },
              ]
            : [],
      }),
      { mode: 0o600, flag: 'wx' },
    );
    if (ref.kind === 'repository') {
      await run(['repo', 'update', 'timonel-source']);
      await run([
        'pull',
        'timonel-source/' + source.name,
        '--version',
        source.version,
        '--destination',
        output,
      ]);
    } else {
      await run(['pull', ref.reference + '@' + source.manifestDigest, '--destination', output]);
    }
    const bytes = await outputArchive(output);
    if (layerSize !== undefined && bytes.length !== layerSize) failed();
    return AcquiredChart.verify(source, bytes, manifest);
  });
}

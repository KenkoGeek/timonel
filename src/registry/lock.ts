import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import {
  canonicalJson,
  digestCanonical,
  isContentDigest,
  type ContentDigest,
} from '../compiler/digest.js';
import { ARCHIVE_LIMITS } from '../importer/archive.js';
import { exactVersion, ResolvedChartSource } from '../importer/source.js';
import { AcquiredChart } from '../integrations/helm/acquire.js';
import { dependencyClosure, lockName, validLocation, type LockedDependency } from './closure.js';

const SCHEMA_VERSION = 1;
const MAX_LOCK_BYTES = 8 * 1024 * 1024;
const token = Symbol('chart-lock');

type PinnedSource = Readonly<
  { version: string; digest: ContentDigest } & (
    | { kind: 'local'; path: string }
    | { kind: 'repository'; repository: string; name: string }
    | { kind: 'oci'; reference: string; manifestDigest: ContentDigest }
  )
>;

function pin(source: ResolvedChartSource): PinnedSource {
  const ref = source.source;
  const common = { version: source.version, digest: source.digest };
  switch (ref.kind) {
    case 'local':
      return Object.freeze({ ...common, kind: 'local', path: ref.path });
    case 'repository':
      return Object.freeze({
        ...common,
        kind: 'repository',
        repository: ref.repository,
        name: ref.name,
      });
    case 'oci':
      if (source.manifestDigest === undefined) invalid();
      return Object.freeze({
        ...common,
        kind: 'oci',
        reference: ref.reference,
        manifestDigest: source.manifestDigest,
      });
  }
}

type LockPayload = Readonly<{
  schemaVersion: 1;
  source: PinnedSource;
  name: string;
  dependencies: readonly LockedDependency[];
}>;

function invalid(): never {
  throw new TimonelError('CHART_LOCK_INVALID');
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolved(value: unknown, name: unknown): ResolvedChartSource {
  if (
    !record(value) ||
    !lockName(name) ||
    !exactVersion(value.version) ||
    !isContentDigest(value.digest)
  )
    invalid();
  const version = value.version;
  const digest = value.digest;
  switch (value.kind) {
    case 'local':
      if (typeof value.path !== 'string') invalid();
      return ResolvedChartSource.resolve({ kind: 'local', path: value.path, version, digest }, [
        { name, version, digest },
      ]);
    case 'repository':
      if (typeof value.repository !== 'string' || value.name !== name) invalid();
      return ResolvedChartSource.resolve(
        { kind: 'repository', repository: value.repository, name, version, digest },
        [{ name, version, digest }],
      );
    case 'oci':
      if (typeof value.reference !== 'string' || !isContentDigest(value.manifestDigest)) invalid();
      return ResolvedChartSource.resolve(
        {
          kind: 'oci',
          reference: value.reference,
          version,
          digest,
          manifestDigest: value.manifestDigest,
        },
        [{ name, version, digest, manifestDigest: value.manifestDigest }],
      );
    default:
      return invalid();
  }
}

function entries(value: unknown): readonly LockedDependency[] {
  if (!Array.isArray(value) || value.length > ARCHIVE_LIMITS.entries) invalid();
  const result: LockedDependency[] = [];
  const seen = new Set<string>();
  let previous = '';
  for (const item of value) {
    if (
      !record(item) ||
      typeof item.path !== 'string' ||
      typeof item.location !== 'string' ||
      !lockName(item.name) ||
      !exactVersion(item.version) ||
      !isContentDigest(item.digest) ||
      (item.format !== 'archive' && item.format !== 'directory')
    )
      invalid();
    const parts = item.path.split('/');
    if (
      parts.length > ARCHIVE_LIMITS.nestedDepth ||
      !parts.every(lockName) ||
      item.path <= previous ||
      !validLocation(item.location, item.format)
    )
      invalid();
    if (parts.length > 1 && !seen.has(parts.slice(0, -1).join('/'))) invalid();
    seen.add(item.path);
    previous = item.path;
    result.push(
      Object.freeze({
        path: item.path,
        location: item.location,
        name: item.name,
        version: item.version,
        digest: item.digest,
        format: item.format,
      }),
    );
  }
  return Object.freeze(result);
}

/**
 * Versioned, canonical content lock for a complete imported chart closure.
 * @remarks Distinct from Helm's Chart.lock. No timestamps, credentials,
 * resolved values or template source are persisted. A lock is integrity
 * evidence, not a publisher signature or permission to contact an origin.
 */
export class ChartLock {
  readonly #payload: LockPayload;
  readonly #source: ResolvedChartSource;
  /** Schema version of the canonical lock document. */
  readonly schemaVersion = SCHEMA_VERSION;
  /** Exact pinned root source. */
  get source(): ResolvedChartSource {
    return this.#source;
  }
  /** Sorted transitive dependencies, including alias occurrences. */
  get dependencies(): readonly LockedDependency[] {
    return this.#payload.dependencies;
  }
  /** SHA-256 of canonical JSON excluding this digest field. */
  readonly digest: ContentDigest;

  private constructor(
    key: typeof token,
    source: ResolvedChartSource,
    dependencies: readonly LockedDependency[],
  ) {
    if (key !== token || !ResolvedChartSource.is(source)) invalid();
    this.#source = source;
    this.#payload = Object.freeze({
      schemaVersion: 1,
      source: pin(source),
      name: source.name,
      dependencies,
    });
    this.digest = digestCanonical(this.#payload);
    Object.freeze(this);
  }

  /** Test whether the value carries the validated lock's private state. */
  static is(value: unknown): value is ChartLock {
    return typeof value === 'object' && value !== null && #payload in value;
  }

  /**
   * Build a lock from exact admitted archive bytes.
   * @param source - Validated pinned chart source.
   * @param archive - Original root chart archive.
   * @param manifest - Original manifest bytes for OCI sources.
   * @throws TimonelError on digest mismatch, unsafe archives, or incomplete
   * or ambiguous dependency closure.
   * @remarks Missing dependencies must be acquired separately; this operation
   * does not contact repositories, repackage charts or evaluate templates.
   */
  static async create(
    source: ResolvedChartSource,
    archive: Uint8Array,
    manifest?: Uint8Array,
  ): Promise<ChartLock> {
    if (!ResolvedChartSource.is(source) || types.isProxy(archive) || !types.isUint8Array(archive))
      invalid();
    if (archive.byteLength > ARCHIVE_LIMITS.compressedBytes)
      throw new TimonelError('CHART_ARCHIVE_LIMIT');
    const acquired = await AcquiredChart.verify(source, Buffer.from(archive), manifest);
    const result = new ChartLock(token, source, dependencyClosure(acquired.chart));
    if (Buffer.byteLength(result.serialize()) > MAX_LOCK_BYTES) invalid();
    return result;
  }

  /**
   * Parse and validate the canonical structure of a version-one lock.
   * @remarks Exact canonical encoding is required; duplicate or unknown fields
   * and noncanonical order are rejected. Chart bytes are verified separately.
   */
  static parse(text: string): ChartLock {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_LOCK_BYTES) invalid();
    try {
      const value: unknown = JSON.parse(text);
      if (
        !record(value) ||
        value.schemaVersion !== SCHEMA_VERSION ||
        !isContentDigest(value.digest)
      )
        invalid();
      const result = new ChartLock(
        token,
        resolved(value.source, value.name),
        entries(value.dependencies),
      );
      if (result.digest !== value.digest || result.serialize() !== text) invalid();
      return result;
    } catch {
      return invalid();
    }
  }

  /** Return canonical JSON, including the payload digest, without a trailing newline. */
  serialize(): string {
    return canonicalJson({ ...this.#payload, digest: this.digest });
  }

  /** Rebuild the complete closure offline and reject any locked-content drift. */
  async verify(archive: Uint8Array, manifest?: Uint8Array): Promise<void> {
    const observed = await ChartLock.create(this.#source, archive, manifest);
    if (observed.serialize() !== this.serialize()) throw new TimonelError('CHART_LOCK_MISMATCH');
  }

  /** Serialize the canonical lock data without exposing private archive contents. */
  toJSON(): object {
    return { ...this.#payload, digest: this.digest };
  }
}

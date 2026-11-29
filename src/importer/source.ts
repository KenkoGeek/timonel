import { types } from 'node:util';
import { compare, parse, satisfies, validRange } from 'semver';
import { TimonelError } from '../contracts/diagnostics.js';
import { isContentDigest, verifyDigest, type ContentDigest } from '../compiler/digest.js';
import { projectPathSegments } from '../compiler/filesystem.js';

/** Optional pin to the exact chart archive bytes, not an OCI manifest. */
interface ArchivePin {
  /** Expected SHA-256 digest of the acquired chart archive. */
  readonly digest?: ContentDigest;
}

/** A local chart path relative to an explicitly approved project root. */
export interface LocalChartSource extends ArchivePin {
  /** Local source discriminant. */
  readonly kind: 'local';
  /** Portable relative chart directory or archive path. */
  readonly path: string;
  /** Optional exact chart metadata version. */
  readonly version?: string;
}

/** A named chart in a conventional HTTPS Helm repository. */
export interface RepositoryChartSource extends ArchivePin {
  /** Repository source discriminant. */
  readonly kind: 'repository';
  /** HTTPS repository base URL without credentials, query or fragment. */
  readonly repository: string;
  /** Chart name in the repository index. */
  readonly name: string;
  /** Explicit exact semantic version or semantic version range. */
  readonly version: string;
}

/** OCI registry origin without an embedded tag or manifest digest. */
interface OciOrigin extends ArchivePin {
  /** OCI source discriminant. */
  readonly kind: 'oci';
  /** Full oci:// registry path, including the final chart name. */
  readonly reference: string;
}

/** OCI sources require an explicit version selector, a manifest digest, or both. */
export type OciChartSource = OciOrigin &
  (
    | { readonly version: string; readonly manifestDigest?: ContentDigest }
    | { readonly version?: string; readonly manifestDigest: ContentDigest }
  );

/** Discriminated source reference; network access and credentials are not part of this contract. */
export type ChartSource = LocalChartSource | RepositoryChartSource | OciChartSource;

/** Metadata evidence obtained from an origin-scoped acquisition or catalog adapter. */
export interface ChartCandidate {
  /** Exact chart name reported by its metadata. */
  readonly name: string;
  /** Canonical semantic chart version, including build metadata if present. */
  readonly version: string;
  /** SHA-256 of the actual chart archive bytes or advertised chart layer. */
  readonly digest: ContentDigest;
  /** For OCI only: separate SHA-256 of the registry manifest bytes. */
  readonly manifestDigest?: ContentDigest;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(value).every((key) => {
    if (typeof key !== 'string' || !keys.includes(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  });
}

/** @internal Canonical exact chart version, retaining build metadata. */
export function exactVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 256) return false;
  const parsed = parse(value);
  return (
    parsed !== null &&
    value === parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '')
  );
}

function selector(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !/[\r\n\t]/.test(value) &&
    (exactVersion(value) || (parse(value) === null && validRange(value) !== null))
  );
}

function name(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 253 &&
    !/[^a-z0-9-]/.test(value) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  );
}

function url(value: unknown, protocol: 'https' | 'oci'): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith(protocol + '://') ||
    /[^a-zA-Z0-9.:/_-]/.test(value)
  )
    invalid();
  const authority = value.slice(protocol.length + 3).split('/')[0];
  if (!authority) invalid();
  const pathStart = value.indexOf('/', protocol.length + 3);
  const rawPath = pathStart === -1 ? '' : value.slice(pathStart + 1);
  if (rawPath.split('/').some((part) => part === '.' || part === '..')) invalid();
  let parsed: URL;
  try {
    parsed = new URL('https://' + value.slice(protocol.length + 3));
  } catch {
    return invalid();
  }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash)
    invalid();
  if (protocol === 'oci') {
    const parts = rawPath.split('/');
    if (
      parts.length < 1 ||
      parts.some((part) => !/^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(part)) ||
      !name(parts.at(-1))
    )
      invalid();
    return 'oci://' + parsed.host + '/' + rawPath;
  }
  return parsed.href.replace(/\/+$/, '');
}

function optionalDigest(value: unknown): ContentDigest | undefined {
  if (value === undefined) return undefined;
  if (!isContentDigest(value)) invalid();
  return value;
}

/** @internal Validate and snapshot a source reference before acquisition. */
export function snapshotSource(value: ChartSource): ChartSource {
  if (
    !record(value, [
      'kind',
      'path',
      'repository',
      'reference',
      'name',
      'version',
      'digest',
      'manifestDigest',
    ])
  )
    invalid();
  const digest = optionalDigest(value.digest);
  const pin = digest === undefined ? {} : { digest };
  switch (value.kind) {
    case 'local': {
      if (
        !record(value, ['kind', 'path', 'version', 'digest']) ||
        typeof value.path !== 'string' ||
        (value.version !== undefined && !exactVersion(value.version))
      )
        invalid();
      projectPathSegments(value.path);
      return Object.freeze({
        kind: 'local',
        path: value.path,
        ...pin,
        ...(value.version === undefined ? {} : { version: value.version }),
      });
    }
    case 'repository':
      if (
        !record(value, ['kind', 'repository', 'name', 'version', 'digest']) ||
        !name(value.name) ||
        !selector(value.version)
      )
        invalid();
      return Object.freeze({
        kind: 'repository',
        repository: url(value.repository, 'https'),
        name: value.name,
        version: value.version,
        ...pin,
      });
    case 'oci': {
      if (!record(value, ['kind', 'reference', 'version', 'manifestDigest', 'digest'])) invalid();
      const reference = url(value.reference, 'oci');
      const manifestDigest = optionalDigest(value.manifestDigest);
      if (value.version !== undefined) {
        if (!selector(value.version)) invalid();
        return Object.freeze({
          kind: 'oci',
          reference,
          version: value.version,
          ...pin,
          ...(manifestDigest === undefined ? {} : { manifestDigest }),
        });
      }
      if (manifestDigest === undefined) invalid();
      return Object.freeze({ kind: 'oci', reference, manifestDigest, ...pin });
    }
    default:
      return invalid();
  }
}

function snapshotCandidate(value: unknown, oci: boolean): ChartCandidate {
  if (
    !record(value, ['name', 'version', 'digest', 'manifestDigest']) ||
    !name(value.name) ||
    !exactVersion(value.version) ||
    !isContentDigest(value.digest)
  )
    invalid();
  const manifestDigest = optionalDigest(value.manifestDigest);
  if (oci !== (manifestDigest !== undefined)) invalid();
  return Object.freeze({
    name: value.name,
    version: value.version,
    digest: value.digest,
    ...(manifestDigest === undefined ? {} : { manifestDigest }),
  });
}

function candidatesSnapshot(values: readonly ChartCandidate[], oci: boolean): ChartCandidate[] {
  if (
    types.isProxy(values) ||
    !Array.isArray(values) ||
    Object.getPrototypeOf(values) !== Array.prototype ||
    Reflect.ownKeys(values).length !== values.length + 1
  )
    invalid();
  const result: ChartCandidate[] = [];
  for (let index = 0; index < values.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(values, String(index));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    result.push(snapshotCandidate(descriptor.value, oci));
  }
  return result;
}

const token = Symbol('resolved-chart-source');

/**
 * Immutable exact version and digest selection from an origin-scoped catalog.
 * @remarks This pins evidence, not an acquisition result. Verify acquired bytes
 * before parsing or use. Only the acquisition adapter may establish their
 * provenance, metadata and archive safety.
 */
export class ResolvedChartSource {
  readonly #validated = true;

  /** Exact pinned source reference, suitable for replay without resolving a range. */
  readonly source: ChartSource;
  /** Exact selected chart name. */
  readonly name: string;
  /** Exact selected canonical semantic version. */
  readonly version: string;
  /** Expected digest of the chart archive bytes. */
  readonly digest: ContentDigest;
  /** Separate expected registry manifest digest for OCI sources. */
  readonly manifestDigest: ContentDigest | undefined;

  private constructor(key: typeof token, source: ChartSource, candidate: ChartCandidate) {
    if (key !== token) invalid();
    this.source =
      source.kind === 'oci'
        ? Object.freeze({
            ...source,
            version: candidate.version,
            digest: candidate.digest,
            manifestDigest: candidate.manifestDigest ?? invalid(),
          })
        : Object.freeze({ ...source, version: candidate.version, digest: candidate.digest });
    this.name = candidate.name;
    this.version = candidate.version;
    this.digest = candidate.digest;
    this.manifestDigest = candidate.manifestDigest;
    Object.freeze(this);
  }

  /** Check whether a value carries the private validated resolution brand. */
  static is(value: unknown): value is ResolvedChartSource {
    return typeof value === 'object' && value !== null && #validated in value && value.#validated;
  }

  /**
   * Resolve an explicit source selector to exactly one pinned candidate.
   * @param source - Local, repository or OCI origin.
   * @param candidates - Metadata from the corresponding origin, not a global catalog.
   * @returns Immutable selected version and digest evidence.
   * @throws TimonelError for invalid source metadata, absent versions, mismatched
   * pins or ambiguous equally ranked candidates.
   * @remarks No network calls or implicit version selection. Explicit ranges
   * use the pinned npm semver implementation; exact versions never fall back.
   */
  static resolve(source: ChartSource, candidates: readonly ChartCandidate[]): ResolvedChartSource {
    const ref = snapshotSource(source);
    const entries = candidatesSnapshot(candidates, ref.kind === 'oci');
    const expectedName =
      ref.kind === 'repository'
        ? ref.name
        : ref.kind === 'oci'
          ? ref.reference.split('/').at(-1)
          : undefined;
    const version = ref.version;
    const manifest = ref.kind === 'oci' ? ref.manifestDigest : undefined;
    const matches = entries.filter(
      (candidate) =>
        (expectedName === undefined || candidate.name === expectedName) &&
        (version === undefined ||
          (exactVersion(version)
            ? candidate.version === version
            : satisfies(candidate.version, version))),
    );
    if (matches.length === 0) throw new TimonelError('CHART_SOURCE_NOT_FOUND');
    const pinned = matches.filter(
      (candidate) =>
        (ref.digest === undefined || candidate.digest === ref.digest) &&
        (manifest === undefined || candidate.manifestDigest === manifest),
    );
    if (pinned.length === 0) throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
    pinned.sort((a, b) => compare(b.version, a.version));
    const selected = pinned[0];
    if (!selected) throw new TimonelError('CHART_SOURCE_NOT_FOUND');
    for (const other of pinned.slice(1)) {
      if (
        ref.kind === 'local' ||
        manifest !== undefined ||
        compare(other.version, selected.version) === 0
      ) {
        if (
          other.version !== selected.version ||
          other.name !== selected.name ||
          other.digest !== selected.digest ||
          other.manifestDigest !== selected.manifestDigest
        )
          throw new TimonelError('CHART_SOURCE_AMBIGUOUS');
      }
    }
    return new ResolvedChartSource(token, ref, selected);
  }

  /**
   * Check acquired archive bytes against the exact pin.
   * @param archive - Original chart archive bytes.
   * @param manifest - Original OCI manifest bytes, required for OCI sources.
   * @throws TimonelError if bytes or digest evidence do not match.
   * @remarks This checks content integrity, not signatures or archive safety.
   * The acquisition adapter must also validate the manifest descriptors,
   * chart metadata and origin before admitting a chart.
   */
  verify(archive: Uint8Array, manifest?: Uint8Array): void {
    if (types.isProxy(archive) || !types.isUint8Array(archive)) invalid();
    if (!verifyDigest(archive, this.digest)) throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
    if (this.manifestDigest === undefined) {
      if (manifest !== undefined) invalid();
      return;
    }
    if (manifest === undefined || types.isProxy(manifest) || !types.isUint8Array(manifest))
      invalid();
    if (!verifyDigest(manifest, this.manifestDigest))
      throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
  }
}

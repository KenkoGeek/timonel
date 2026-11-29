import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { types } from 'node:util';
import { TimonelError } from '../contracts/diagnostics.js';
import { isContentDigest, verifyDigest, type ContentDigest } from '../compiler/digest.js';
import { resolveProjectFile, writeAtomicFile } from '../compiler/filesystem.js';
import { ARCHIVE_LIMITS } from '../importer/archive.js';
import { readBoundedFile } from '../importer/local.js';
import { MANIFEST_LIMIT } from '../integrations/helm/catalog.js';
import { ChartLock } from './lock.js';

const MAX_LOCK_BYTES = 8 * 1024 * 1024;
type Category = 'archives' | 'manifests' | 'locks';

const cachedChartToken = Symbol('cached-chart');
let createCachedChart: (
  lock: ChartLock,
  archive: Buffer,
  manifest: Buffer | undefined,
) => CachedChart;

/** Verified original chart bytes and their exact content lock. */
export class CachedChart {
  readonly #archive: Buffer;
  readonly #manifest: Buffer | undefined;
  /** Canonical lock associated with this content. */
  readonly lock: ChartLock;

  private constructor(
    token: typeof cachedChartToken,
    lock: ChartLock,
    archive: Buffer,
    manifest: Buffer | undefined,
  ) {
    if (token !== cachedChartToken) invalid();
    this.lock = lock;
    this.#archive = Buffer.from(archive);
    this.#manifest = manifest === undefined ? undefined : Buffer.from(manifest);
    Object.freeze(this);
  }

  static {
    createCachedChart = (lock, archive, manifest) =>
      new CachedChart(cachedChartToken, lock, archive, manifest);
  }

  /** Return a defensive copy of the original chart archive. */
  readArchive(): Uint8Array {
    return Buffer.from(this.#archive);
  }

  /** Return a defensive copy of the original OCI manifest, if applicable. */
  readManifest(): Uint8Array | undefined {
    return this.#manifest === undefined ? undefined : Buffer.from(this.#manifest);
  }

  /** Serialize lock metadata only, never the chart bytes. */
  toJSON(): object {
    return { lock: this.lock };
  }
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function unsafe(): never {
  throw new TimonelError('CHART_CACHE_UNSAFE');
}
function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
function snapshot(value: Uint8Array, limit: number): Buffer {
  if (types.isProxy(value) || !types.isUint8Array(value)) invalid();
  if (value.byteLength > limit) throw new TimonelError('CHART_ARCHIVE_LIMIT');
  return Buffer.from(value);
}
function key(category: Category, digest: ContentDigest): string {
  if (!isContentDigest(digest)) invalid();
  return category + '/' + digest.slice(7);
}

/**
 * Offline content-addressed chart storage.
 * @remarks The existing root and its parents must be controlled by the caller.
 * No network, fallback resolution, automatic eviction or repair. A lock is
 * published last, after its verified blobs. Individual writes are atomic;
 * the collection is not a multi-file transaction. Serialize writes to a
 * shared cache root; competing writers may fail closed.
 */
export class ChartCache {
  readonly #root: string;

  /** @param root - Existing absolute private cache directory. */
  constructor(root: string) {
    if (typeof root !== 'string' || !isAbsolute(root)) invalid();
    this.#root = root;
    Object.freeze(this);
  }

  async #rootPath(): Promise<string> {
    try {
      const stat = await lstat(this.#root, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink()) unsafe();
      const path = await realpath(this.#root);
      const resolved = await lstat(path, { bigint: true });
      if (resolved.dev !== stat.dev || resolved.ino !== stat.ino) unsafe();
      return path;
    } catch (error) {
      if (error instanceof TimonelError) throw error;
      throw new TimonelError('CHART_CACHE_UNSAFE');
    }
  }

  async #directory(root: string, category: Category, create: boolean): Promise<void> {
    const path = join(root, category);
    try {
      if (create) {
        try {
          await mkdir(path, { mode: 0o700 });
        } catch (error) {
          if (!(
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'EEXIST'
          ))
            throw error;
        }
      }
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) unsafe();
    } catch (error) {
      if (missing(error)) throw new TimonelError('CHART_CACHE_MISS');
      if (error instanceof TimonelError) throw error;
      unsafe();
    }
  }

  async #read(
    root: string,
    category: Category,
    digest: ContentDigest,
    limit: number,
  ): Promise<Buffer> {
    const relative = key(category, digest);
    await this.#directory(root, category, false);
    try {
      const path = await resolveProjectFile(root, relative);
      const bytes = await readBoundedFile(path, limit);
      if (category !== 'locks' && !verifyDigest(bytes, digest))
        throw new TimonelError('CHART_CACHE_CORRUPT');
      return bytes;
    } catch (error) {
      if (missing(error)) throw new TimonelError('CHART_CACHE_MISS');
      if (error instanceof TimonelError) {
        if (error.diagnostic.code === 'CHART_CACHE_CORRUPT') throw error;
        if (error.diagnostic.code === 'CHART_ARCHIVE_LIMIT')
          throw new TimonelError('CHART_CACHE_CORRUPT');
      }
      return unsafe();
    }
  }

  async #publish(
    root: string,
    category: Category,
    digest: ContentDigest,
    bytes: Buffer,
    limit: number,
  ): Promise<void> {
    await this.#directory(root, category, true);
    try {
      const existing = await this.#read(root, category, digest, limit);
      if (!existing.equals(bytes)) throw new TimonelError('CHART_CACHE_CORRUPT');
      return;
    } catch (error) {
      if (!(error instanceof TimonelError && error.diagnostic.code === 'CHART_CACHE_MISS'))
        throw error;
    }
    await writeAtomicFile(root, key(category, digest), bytes);
    const observed = await this.#read(root, category, digest, limit);
    if (!observed.equals(bytes)) throw new TimonelError('CHART_CACHE_CORRUPT');
  }

  /**
   * Admit exact original chart bytes and their lock, without contacting an origin.
   * @param lock - Content lock created or parsed by Timonel.
   * @param archive - Original archive bytes.
   * @param manifest - Original OCI manifest bytes when required.
   * @returns Digest of the stored canonical lock.
   * @throws TimonelError for mismatched content, unsafe paths or corrupt existing blobs.
   */
  async put(lock: ChartLock, archive: Uint8Array, manifest?: Uint8Array): Promise<ContentDigest> {
    if (!ChartLock.is(lock)) invalid();
    const bytes = snapshot(archive, ARCHIVE_LIMITS.compressedBytes);
    const evidence = manifest === undefined ? undefined : snapshot(manifest, MANIFEST_LIMIT);
    const checked = ChartLock.parse(lock.serialize());
    await checked.verify(bytes, evidence);
    const root = await this.#rootPath();
    await this.#publish(
      root,
      'archives',
      checked.source.digest,
      bytes,
      ARCHIVE_LIMITS.compressedBytes,
    );
    if (checked.source.manifestDigest !== undefined && evidence !== undefined) {
      await this.#publish(
        root,
        'manifests',
        checked.source.manifestDigest,
        evidence,
        MANIFEST_LIMIT,
      );
    }
    await this.#publish(
      root,
      'locks',
      checked.digest,
      Buffer.from(checked.serialize()),
      MAX_LOCK_BYTES,
    );
    return checked.digest;
  }

  /**
   * Recover and revalidate the exact lock and all original chart bytes offline.
   * @param digest - Expected canonical lock digest.
   * @throws TimonelError on cache miss, corruption, invalid closure or unsafe filesystem.
   */
  async get(digest: ContentDigest): Promise<CachedChart> {
    if (!isContentDigest(digest)) invalid();
    const root = await this.#rootPath();
    const text = await this.#read(root, 'locks', digest, MAX_LOCK_BYTES);
    let lock: ChartLock;
    try {
      lock = ChartLock.parse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(text),
      );
      if (lock.digest !== digest) throw new TimonelError('CHART_CACHE_CORRUPT');
    } catch {
      throw new TimonelError('CHART_CACHE_CORRUPT');
    }
    const archive = await this.#read(
      root,
      'archives',
      lock.source.digest,
      ARCHIVE_LIMITS.compressedBytes,
    );
    const manifest =
      lock.source.manifestDigest === undefined
        ? undefined
        : await this.#read(root, 'manifests', lock.source.manifestDigest, MANIFEST_LIMIT);
    try {
      await lock.verify(archive, manifest);
    } catch {
      throw new TimonelError('CHART_CACHE_CORRUPT');
    }
    return createCachedChart(lock, archive, manifest);
  }
}

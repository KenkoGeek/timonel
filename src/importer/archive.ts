import { types } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { extract } from 'tar-stream';
import { isMap, parseDocument } from 'yaml';
import { TimonelError } from '../contracts/diagnostics.js';
import { isContentDigest, sha256, verifyDigest, type ContentDigest } from '../compiler/digest.js';
import { projectPathSegments } from '../compiler/filesystem.js';

/** Hard admission limits; nested chart archives share the expanded-byte and entry budgets. */
export const ARCHIVE_LIMITS = Object.freeze({
  compressedBytes: 32 * 1024 * 1024,
  expandedBytes: 128 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024,
  metadataBytes: 256 * 1024,
  entries: 10_000,
  nestedDepth: 8,
});

/** @internal Shared admission budget for archives in a single acquisition. */
export interface ArchiveBudget {
  expandedBytes: number;
  entries: number;
}

interface Frame {
  offset: number;
  size: number;
  directory: boolean;
}

/** A validated archive file. The path is relative to the chart root. */
export interface ArchiveFile {
  readonly path: string;
  readonly size: number;
  /** Obtain a defensive copy of the original file bytes. */
  read(): Uint8Array;
}

/** A packaged child already validated under the parent's shared archive budget. */
export interface PackagedChart {
  readonly path: string;
  readonly digest: ContentDigest;
  readonly chart: ReadChartArchive;
}

/** Validated chart metadata and opaque original files, with no filesystem extraction. */
export interface ReadChartArchive {
  readonly name: string;
  readonly version: string;
  readonly files: readonly ArchiveFile[];
  readonly packages: readonly PackagedChart[];
}

function unsafe(): never {
  throw new TimonelError('CHART_ARCHIVE_UNSAFE');
}

function limit(): never {
  throw new TimonelError('CHART_ARCHIVE_LIMIT');
}

function zeros(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

// Strict USTAR framing policy ahead of the upstream parser. Hidden PAX/GNU
// records, sparse extensions and alternate framing must not reach another
// consumer with semantics different from those validated by Timonel.
function frames(data: Buffer, budget: ArchiveBudget): Frame[] {
  const result: Frame[] = [];
  let offset = 0;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (zeros(header)) {
      if (data.length - offset < 1024 || data.length % 512 !== 0 || !zeros(data.subarray(offset)))
        unsafe();
      return result;
    }
    if (++budget.entries > ARCHIVE_LIMITS.entries) limit();
    if (
      header.toString('ascii', 257, 263) !== 'ustar\0' ||
      header.toString('ascii', 263, 265) !== '00'
    )
      unsafe();
    const flag = header[156];
    if (flag !== 0 && flag !== 48 && flag !== 53) unsafe();
    if (!zeros(header.subarray(157, 257))) unsafe();
    const field = header.toString('latin1', 124, 136);
    if (!/^[0-7]+[\0 ]*$/.test(field)) unsafe();
    const size = Number.parseInt(field, 8);
    if (!Number.isSafeInteger(size) || size < 0 || (flag === 53 && size !== 0)) unsafe();
    if (size > ARCHIVE_LIMITS.fileBytes) limit();
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    if (next > data.length || !zeros(data.subarray(offset + 512 + size, next))) unsafe();
    result.push({ offset, size, directory: flag === 53 });
    offset = next;
  }
  return unsafe();
}

function portable(path: string, directory: boolean): string[] {
  const name = directory && path.endsWith('/') ? path.slice(0, -1) : path;
  // Restrict archive names to a portable ASCII profile: no Unicode/case aliases
  // between filesystems, invalid UTF-8 replacement characters or control bytes.
  if (name.length > 255 || /[^A-Za-z0-9_.+@ /-]/.test(name)) unsafe();
  let parts: string[];
  try {
    parts = projectPathSegments(name);
  } catch {
    return unsafe();
  }
  if (parts.length > 64 || parts.some((part) => part.length > 255)) limit();
  return parts;
}

class Paths {
  readonly #entries = new Map<string, { path: string; file: boolean; explicit: boolean }>();
  #root: string | undefined;

  add(path: string, directory: boolean): string {
    const parts = portable(path, directory);
    const root = parts[0];
    if (
      !root ||
      (this.#root !== undefined && root !== this.#root) ||
      (parts.length === 1 && !directory)
    )
      unsafe();
    this.#root = root;
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.toLowerCase();
      const leaf = i === parts.length;
      const file = leaf && !directory;
      const existing = this.#entries.get(key);
      if (existing) {
        if (existing.path !== prefix || existing.file || file || (leaf && existing.explicit))
          unsafe();
        if (leaf) existing.explicit = true;
      } else {
        this.#entries.set(key, { path: prefix, file, explicit: leaf });
      }
    }
    return parts.slice(1).join('/');
  }

  get root(): string {
    return this.#root ?? unsafe();
  }
}

async function parseTar(
  data: Buffer,
  expected: readonly Frame[],
): Promise<{ root: string; files: readonly ArchiveFile[] }> {
  const reader = extract();
  const paths = new Paths();
  const files: ArchiveFile[] = [];
  let index = 0;
  return new Promise((resolve, reject) => {
    const fail = (error: unknown) => {
      const safe = error instanceof TimonelError ? error : new TimonelError('CHART_ARCHIVE_UNSAFE');
      reject(safe);
      reader.destroy(safe);
    };
    reader.on('error', fail);
    reader.on('entry', (header, stream, next) => {
      try {
        const frame = expected[index++];
        if (
          !frame ||
          stream.offset !== frame.offset ||
          header.size !== frame.size ||
          header.type !== (frame.directory ? 'directory' : 'file') ||
          header.pax != null
        )
          unsafe();
        const path = paths.add(header.name, frame.directory);
        let length = 0;
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: unknown) => {
          try {
            if (!Buffer.isBuffer(chunk)) unsafe();
            length += chunk.length;
            if (length > frame.size) unsafe();
            if (!frame.directory) chunks.push(Buffer.from(chunk));
          } catch (error) {
            fail(error);
          }
        });
        stream.on('error', fail);
        stream.on('end', () => {
          try {
            if (length !== frame.size) unsafe();
            if (!frame.directory) {
              const content = Buffer.concat(chunks, length);
              files.push(Object.freeze({ path, size: length, read: () => Buffer.from(content) }));
            }
            next();
          } catch (error) {
            fail(error);
          }
        });
        stream.resume();
      } catch (error) {
        fail(error);
      }
    });
    reader.on('finish', () => {
      try {
        if (index !== expected.length) unsafe();
        resolve({
          root: paths.root,
          files: Object.freeze(
            files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
          ),
        });
      } catch (error) {
        fail(error);
      }
    });
    reader.end(data);
  });
}

function metadata(files: readonly ArchiveFile[], root: string): { name: string; version: string } {
  const file = files.find((entry) => entry.path === 'Chart.yaml');
  if (!file) unsafe();
  if (file.size > ARCHIVE_LIMITS.metadataBytes) limit();
  const bytes = file.read();
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const doc = parseDocument(text, { uniqueKeys: true, strict: true, schema: 'core' });
    if (doc.errors.length || !isMap(doc.contents)) unsafe();
    const name: unknown = doc.get('name');
    const version: unknown = doc.get('version');
    const apiVersion: unknown = doc.get('apiVersion');
    if (
      typeof name !== 'string' ||
      name !== root ||
      typeof version !== 'string' ||
      (apiVersion !== 'v1' && apiVersion !== 'v2')
    )
      unsafe();
    return { name, version };
  } catch (error) {
    if (error instanceof TimonelError) throw error;
    return unsafe();
  }
}

async function read(
  bytes: Uint8Array,
  budget: ArchiveBudget,
  depth: number,
): Promise<ReadChartArchive> {
  if (bytes.byteLength > ARCHIVE_LIMITS.compressedBytes || depth > ARCHIVE_LIMITS.nestedDepth)
    limit();
  if (bytes[0] !== 31 || bytes[1] !== 139) unsafe();
  if (budget.expandedBytes <= 0) limit();
  let data: Buffer;
  try {
    data = gunzipSync(bytes, { maxOutputLength: budget.expandedBytes });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE')
      return limit();
    return unsafe();
  }
  budget.expandedBytes -= data.length;
  const parsed = await parseTar(data, frames(data, budget));
  const identity = metadata(parsed.files, parsed.root);
  const packages: PackagedChart[] = [];
  for (const file of parsed.files) {
    // Helm loads packaged children under charts/, including descendants of
    // unpacked children. Check their contents against the same shared budget.
    if (file.path.split('/').includes('charts') && file.path.endsWith('.tgz')) {
      const content = file.read();
      packages.push(
        Object.freeze({
          path: file.path,
          digest: sha256(content),
          chart: await read(content, budget, depth + 1),
        }),
      );
    }
  }
  return Object.freeze({ ...identity, files: parsed.files, packages: Object.freeze(packages) });
}

/**
 * Validate a pinned gzip-compressed Helm archive before exposing any contents.
 * @remarks Strict portable USTAR profile; no on-disk extraction, links,
 * special entries, PAX/GNU extensions, sparse files or ambiguous paths.
 * Imported templates are opaque bytes, not trusted executable source.
 */
export async function readChartArchive(
  bytes: Uint8Array,
  expected: ContentDigest,
  budget: ArchiveBudget = { expandedBytes: ARCHIVE_LIMITS.expandedBytes, entries: 0 },
): Promise<ReadChartArchive> {
  if (types.isProxy(bytes) || !types.isUint8Array(bytes) || !isContentDigest(expected)) {
    throw new TimonelError('INVALID_INPUT');
  }
  if (bytes.byteLength > ARCHIVE_LIMITS.compressedBytes) limit();
  const snapshot = Buffer.from(bytes);
  if (!verifyDigest(snapshot, expected)) throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
  return read(snapshot, budget, 0);
}

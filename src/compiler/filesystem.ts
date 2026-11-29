import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { TimonelError } from '../contracts/diagnostics.js';

interface DirectoryIdentity {
  readonly path: string;
  readonly stats: BigIntStats;
}

interface ResolvedFile {
  readonly path: string;
  readonly directories: readonly DirectoryIdentity[];
  readonly existing: BigIntStats | undefined;
}

/** Internal input for a single atomic artifact write. Streams may fail before publication. */
export type ArtifactContent = string | Uint8Array | AsyncIterable<Uint8Array>;

/** Options governing a single artifact publication. */
export interface AtomicWriteOptions {
  /** Replace an existing regular file only when explicitly enabled. */
  readonly overwrite?: boolean;
  /** Cancel before publication; cancellation cannot undo a committed write. */
  readonly signal?: AbortSignal;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function operationFailed(error: unknown): TimonelError {
  return error instanceof TimonelError
    ? error
    : new TimonelError('OPERATION_FAILED', { cause: error });
}

async function statIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/** @internal Validate the syntax of a portable project-relative path. */
export function projectPathSegments(relativePath: string): string[] {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    Buffer.from(relativePath, 'utf8').toString('utf8') !== relativePath ||
    /[\\:*?"<>|]/.test(relativePath) ||
    Array.from(relativePath).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  )
    return invalid();
  const parts = relativePath.split('/');
  for (const part of parts) {
    if (
      part === '' ||
      part === '.' ||
      part === '..' ||
      part.endsWith('.') ||
      part.endsWith(' ') ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
    )
      return invalid();
  }
  return parts;
}

async function inspect(root: string, relativePath: string): Promise<ResolvedFile> {
  const parts = projectPathSegments(relativePath);
  if (typeof root !== 'string' || !isAbsolute(root)) return invalid();
  const rootPath = resolve(root);
  const suppliedRoot = await lstat(rootPath, { bigint: true });
  if (!suppliedRoot.isDirectory() || suppliedRoot.isSymbolicLink()) return invalid();
  // Canonicalize the explicitly trusted root (e.g. macOS /var aliases).
  // Do not follow symlinks in any descendant component.
  const canonical = await realpath(rootPath);
  const rootStats = await lstat(canonical, { bigint: true });
  if (!rootStats.isDirectory() || !sameIdentity(suppliedRoot, rootStats)) return invalid();
  const directories: DirectoryIdentity[] = [{ path: canonical, stats: rootStats }];
  let current = canonical;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const stats = await lstat(current, { bigint: true });
    if (!stats.isDirectory() || stats.isSymbolicLink()) return invalid();
    directories.push({ path: current, stats });
  }
  const leaf = parts.at(-1) ?? invalid();
  const path = join(current, leaf);
  const existing = await statIfPresent(path);
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) return invalid();
  return { path, directories, existing };
}

async function verifyDirectories(directories: readonly DirectoryIdentity[]): Promise<void> {
  for (const directory of directories) {
    const current = await lstat(directory.path, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      !sameIdentity(current, directory.stats)
    )
      return invalid();
  }
}

function verifyDestination(initial: ResolvedFile, current: ResolvedFile): void {
  if (
    initial.path !== current.path ||
    initial.directories.length !== current.directories.length ||
    initial.directories.some((entry, index) => {
      const other = current.directories[index];
      return !other || other.path !== entry.path || !sameIdentity(entry.stats, other.stats);
    })
  )
    return invalid();
  if (
    initial.existing &&
    (!current.existing || !sameIdentity(initial.existing, current.existing))
  ) {
    throw new TimonelError('BLOCKING_FINDING');
  }
  if (!initial.existing && current.existing) throw new TimonelError('BLOCKING_FINDING');
}

/**
 * Resolve a portable project-relative regular-file path under an existing trusted root.
 * @param root - Absolute path to the explicitly selected project directory.
 * @param relativePath - Slash-delimited path with existing parent directories.
 * @returns Canonical absolute target; the final regular file may be absent.
 * @throws TimonelError for invalid paths, symlinks, nonregular files or I/O failure.
 * @remarks This is a validation snapshot, not a capability for later unrestricted I/O.
 * The caller must control the directory tree against hostile concurrent replacement.
 */
export async function resolveProjectFile(root: string, relativePath: string): Promise<string> {
  try {
    return (await inspect(root, relativePath)).path;
  } catch (error) {
    throw operationFailed(error);
  }
}

async function writeContent(
  handle: FileHandle,
  content: ArtifactContent,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (typeof content === 'string' || content instanceof Uint8Array) {
    await handle.writeFile(content);
  } else {
    for await (const chunk of content) {
      signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) invalid();
      await handle.writeFile(chunk);
    }
  }
  signal?.throwIfAborted();
}

async function cleanupTemporary(
  path: string,
  expected: BigIntStats,
  directories: readonly DirectoryIdentity[],
): Promise<void> {
  await verifyDirectories(directories);
  const current = await statIfPresent(path);
  if (!current) return;
  if (!current.isFile() || !sameIdentity(expected, current)) return invalid();
  await unlink(path);
}

/**
 * Write one artifact atomically, without exposing a partially written destination.
 * @param root - Existing absolute project directory controlled by the caller.
 * @param relativePath - Portable project-relative file path; parents must exist.
 * @param content - UTF-8 text, bytes or sequential byte chunks.
 * @param options - Explicit replacement and optional pre-publication cancellation.
 * @throws TimonelError for invalid paths, collisions, I/O or incomplete cleanup.
 * @remarks Writes a private mode-0600 temporary file in the target directory and
 * flushes its content before publication. For a new file, link is exclusive;
 * an explicitly approved replacement uses rename. Both require local filesystem
 * support. Existing file modes are not preserved. This is single-file atomicity,
 * not a multi-file transaction or a guarantee of crash-durable directory metadata.
 * Untrusted paths are rejected, but the root and its descendants must not be
 * writable by hostile concurrent processes; Node does not expose openat-style
 * directory-relative primitives here. Cancellation before publication preserves
 * the previous target; it cannot reverse publication. If cleanup fails after
 * publication, an incomplete diagnostic is returned; the destination may already
 * contain the complete artifact. Callers must inspect it before retrying.
 */
export async function writeAtomicFile(
  root: string,
  relativePath: string,
  content: ArtifactContent,
  options: AtomicWriteOptions = {},
): Promise<void> {
  let handle: FileHandle | undefined;
  let temporary: string | undefined;
  let temporaryIdentity: BigIntStats | undefined;
  let initial: ResolvedFile | undefined;
  let failure: TimonelError | undefined;
  try {
    const { overwrite, signal } = options;
    signal?.throwIfAborted();
    if (overwrite !== undefined && typeof overwrite !== 'boolean') invalid();
    initial = await inspect(root, relativePath);
    if (initial.existing && !overwrite) throw new TimonelError('BLOCKING_FINDING');
    temporary = join(dirname(initial.path), '.timonel-' + randomUUID() + '.tmp');
    if (temporary === initial.path) invalid();
    await verifyDirectories(initial.directories);
    handle = await open(temporary, 'wx', 0o600);
    temporaryIdentity = await handle.stat({ bigint: true });
    await writeContent(handle, content, signal);
    await handle.sync();
    await handle.close();
    handle = undefined;

    const current = await inspect(root, relativePath);
    verifyDestination(initial, current);
    const prepared = await lstat(temporary, { bigint: true });
    if (!prepared.isFile() || !sameIdentity(temporaryIdentity, prepared)) invalid();
    signal?.throwIfAborted();
    if (initial.existing) {
      await rename(temporary, initial.path);
      temporary = undefined;
    } else {
      // link atomically fails on EEXIST, even if another writer wins after inspection.
      await link(temporary, initial.path);
    }
  } catch (error) {
    failure = operationFailed(error);
  }

  // Collect cleanup failures explicitly instead of replacing the original
  // exception from a finally block. Try to close the handle even if stat fails.
  const cleanupErrors: unknown[] = [];
  if (handle) {
    try {
      temporaryIdentity ??= await handle.stat({ bigint: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await handle.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (temporary && temporaryIdentity && initial) {
    try {
      await cleanupTemporary(temporary, temporaryIdentity, initial.directories);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (cleanupErrors.length) {
    throw new TimonelError('INCOMPLETE_EVIDENCE', {
      cause: new AggregateError(
        failure ? [failure, ...cleanupErrors] : cleanupErrors,
        'Artifact operation or cleanup could not be fully confirmed.',
      ),
    });
  }
  if (failure) throw failure;
}

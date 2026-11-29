import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { TimonelError } from '../contracts/diagnostics.js';
import { projectPathSegments } from '../compiler/filesystem.js';
import { sha256 } from '../compiler/digest.js';
import { ARCHIVE_LIMITS, readChartArchive, type ArchiveBudget } from './archive.js';

function unsafe(): never {
  throw new TimonelError('CHART_ARCHIVE_UNSAFE');
}
function limit(): never {
  throw new TimonelError('CHART_ARCHIVE_LIMIT');
}

/** Read an existing regular file without following its final symlink. */
export async function readBoundedFile(path: string, max: number): Promise<Buffer> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) unsafe();
  if (before.size > BigInt(max)) limit();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = await handle.stat({ bigint: true });
    if (
      !initial.isFile() ||
      initial.dev !== before.dev ||
      initial.ino !== before.ino ||
      initial.size !== before.size ||
      initial.nlink !== 1n
    )
      unsafe();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, max + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > max) limit();
      chunks.push(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat({ bigint: true });
    if (
      after.size !== BigInt(total) ||
      after.mtimeNs !== initial.mtimeNs ||
      after.ctimeNs !== initial.ctimeNs
    )
      unsafe();
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}

/** Resolve a local source within a caller-controlled project root, without descendant symlinks. */
export async function resolveLocalSource(root: string, path: string): Promise<string> {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new TimonelError('INVALID_INPUT');
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) unsafe();
  let current = await realpath(root);
  for (const part of projectPathSegments(path)) {
    current = join(current, part);
    const stats = await lstat(current);
    if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) unsafe();
  }
  return current;
}

/**
 * Copy a local chart tree into a private staging directory for Helm packaging.
 * @remarks Caller controls the source tree against concurrent parent replacement.
 * No links, special files, over-budget files, or unvalidated packaged dependencies.
 */
export async function snapshotLocalDirectory(source: string, destination: string): Promise<void> {
  const budget: ArchiveBudget = { expandedBytes: ARCHIVE_LIMITS.expandedBytes, entries: 0 };
  async function walk(from: string, to: string, relative: string, depth: number): Promise<void> {
    if (depth > 64) limit();
    await mkdir(to, { mode: 0o700 });
    const seen = new Set<string>();
    for (const entry of (await readdir(from)).sort()) {
      if (++budget.entries > ARCHIVE_LIMITS.entries) limit();
      if (/[^A-Za-z0-9_.+@ /-]/.test(entry)) unsafe();
      projectPathSegments(entry);
      const folded = entry.toLowerCase();
      if (seen.has(folded)) unsafe();
      seen.add(folded);
      const input = join(from, entry);
      const output = join(to, entry);
      const path = relative + entry;
      const stat = await lstat(input);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await walk(input, output, path + '/', depth + 1);
      } else {
        const bytes = await readBoundedFile(
          input,
          Math.min(ARCHIVE_LIMITS.fileBytes, budget.expandedBytes),
        );
        budget.expandedBytes -= bytes.length;
        if (path.split('/').includes('charts') && path.endsWith('.tgz')) {
          // Validate before Helm reads nested archives.
          await readChartArchive(bytes, sha256(bytes), budget);
        }
        await writeFile(output, bytes, { flag: 'wx', mode: 0o600 });
      }
    }
  }
  await walk(source, destination, '', 0);
}

import { TimonelError } from '../contracts/diagnostics.js';
import { ARCHIVE_LIMITS } from '../importer/archive.js';

const MAX_FILES = 20_000;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_IGNORE_BYTES = 16 * 1024 * 1024;
const MAX_IGNORE_RULES = 100_000;

function limit(): never {
  throw new TimonelError('CHART_ARCHIVE_LIMIT');
}

/** @internal Shared native/mixed chart output budget, counted per physical placement. */
export class PackagingBudget {
  #files = 0;
  #bytes = 0;
  /** Charge one file before appending it to the compilation output. */
  add(bytes: number): void {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > ARCHIVE_LIMITS.fileBytes ||
      ++this.#files > MAX_FILES ||
      (this.#bytes += bytes) > MAX_BYTES
    )
      limit();
  }
}

/** @internal Bound the lifted ignore rules before accumulating their strings. */
export class IgnoreBudget {
  #rules = 0;
  #bytes = 0;
  add(path: string): void {
    if (
      ++this.#rules > MAX_IGNORE_RULES ||
      (this.#bytes += Buffer.byteLength(path, 'utf8') + 1) > MAX_IGNORE_BYTES
    )
      limit();
  }
}

/** @internal Enforce the final mixed file budget without reading opaque archives twice. */
export function assertPackagingBudget(
  files: readonly ({ readonly content: string } | { read(): Uint8Array })[],
): void {
  const budget = new PackagingBudget();
  for (const file of files)
    budget.add(
      'content' in file ? Buffer.byteLength(file.content, 'utf8') : file.read().byteLength,
    );
}

import { TimonelError } from '../contracts/diagnostics.js';
import { projectPathSegments } from './filesystem.js';

/** @internal Detect duplicate, case-alias and file/directory conflicts before IO. */
export function assertPortableChartPaths(files: readonly { readonly path: string }[]): void {
  const entries = new Map<string, { readonly path: string; readonly file: boolean }>();
  for (const { path } of files) {
    const parts = projectPathSegments(path);
    if (
      path.length > 4096 ||
      parts.length > 256 ||
      parts.some((part) => part.length > 255 || !/^[A-Za-z0-9_.+@ -]+$/.test(part))
    )
      throw new TimonelError('INVALID_INPUT');
    let prefix = '';
    for (let i = 0; i < parts.length; i++) {
      prefix += (i === 0 ? '' : '/') + parts[i];
      const key = prefix.toLowerCase();
      const file = i === parts.length - 1;
      const existing = entries.get(key);
      if (existing !== undefined) {
        if (existing.path !== prefix || existing.file || file)
          throw new TimonelError('CHART_FILE_COLLISION');
      } else entries.set(key, { path: prefix, file });
    }
  }
}

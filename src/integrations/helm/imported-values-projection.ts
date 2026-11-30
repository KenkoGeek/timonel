import { TimonelError } from '../../contracts/diagnostics.js';
import { ARCHIVE_LIMITS, readChartArchive, type ReadChartArchive } from '../../importer/archive.js';
import { validLocation } from '../../registry/closure.js';
import { ValueSchema } from '../../type-system/schema.js';
import type { ImportedChartFile } from '../../compiler/imported-dependencies.js';
import { assertOfflineSchema } from './offline-schema.js';
import { assertPortableChartPaths } from '../../compiler/portable-paths.js';

type View = Pick<ReadChartArchive, 'files' | 'packages'>;
export interface ProjectedFile {
  readonly path: string;
  readonly content: Uint8Array;
}

const METADATA = new Set([
  'Chart.yaml',
  'Chart.lock',
  'values.yaml',
  'values.schema.json',
  'requirements.yaml',
  'requirements.lock',
]);

function blocked(): never {
  throw new TimonelError('CHART_IMPORTED_VALUES_BLOCKED');
}

/**
 * @internal Project exact chart metadata and complete original schemas from
 * verified imports. Never stage upstream templates, hooks, CRDs or assets.
 * Supplemental authoring contracts cannot silently disappear in Helm's
 * validator, so this profile rejects them rather than claiming parity.
 */
export async function projectImportedValues(
  imports: readonly ImportedChartFile[],
): Promise<readonly ProjectedFile[]> {
  const budget = { expandedBytes: ARCHIVE_LIMITS.expandedBytes, entries: 0 };
  const files: ProjectedFile[] = [];
  function add(path: string, content: Uint8Array) {
    files.push(Object.freeze({ path, content }));
  }
  function project(view: View, prefix: string, depth: number): void {
    if (depth > ARCHIVE_LIMITS.nestedDepth) throw new TimonelError('CHART_ARCHIVE_LIMIT');
    const metadata = view.files.find((file) => file.path === 'Chart.yaml');
    const schemaFile = view.files.find((file) => file.path === 'values.schema.json');
    if (!metadata || !schemaFile) blocked();
    // The loader gives the last of the two lock documents precedence.
    // Reordering a competing legacy lock would change archive semantics.
    if (
      view.files.some((file) => file.path === 'Chart.lock') &&
      view.files.some((file) => file.path === 'requirements.lock')
    )
      blocked();
    const schemaBytes = schemaFile.read();
    assertOfflineSchema(schemaBytes);
    if (!ValueSchema.read(schemaBytes).complete) blocked();
    for (const file of view.files) {
      if (METADATA.has(file.path))
        add(prefix + file.path, file.path === 'values.schema.json' ? schemaBytes : file.read());
    }
    const locations = new Set<string>();
    for (const file of view.files) {
      // Helm LoadFiles treats any .prov leaf under charts/ as opaque
      // provenance rather than a subchart entry.
      if (!file.path.startsWith('charts/') || file.path.endsWith('.prov')) continue;
      const part = file.path.slice(7).split('/')[0];
      if (!part || part.startsWith('_') || part.startsWith('.')) continue;
      locations.add('charts/' + part);
    }
    for (const location of [...locations].sort()) {
      const packaged = location.endsWith('.tgz');
      if (!validLocation(location, packaged ? 'archive' : 'directory')) blocked();
      // Keep packaged children distinct from unpacked directories, with an
      // unambiguous generated suffix. Helm uses Chart.yaml name, not this path.
      const target = prefix + location + (packaged ? '.timonel-projection' : '') + '/';
      if (packaged) {
        const child = view.packages.find((item) => item.path === location);
        if (!child) blocked();
        project(child.chart, target, depth + 1);
      } else {
        const relative = location + '/';
        const child: View = {
          files: view.files
            .filter((file) => file.path.startsWith(relative))
            .map((file) => ({
              path: file.path.slice(relative.length),
              size: file.size,
              read: () => file.read(),
            })),
          packages: view.packages
            .filter((item) => item.path.startsWith(relative))
            .map((item) => ({ ...item, path: item.path.slice(relative.length) })),
        };
        project(child, target, depth + 1);
      }
    }
  }
  for (const file of imports) {
    if (file.schema.kind !== 'schema' || file.schema.supplemental !== undefined) blocked();
    const archive = await readChartArchive(file.read(), file.digest, budget);
    const schema = archive.files.find((entry) => entry.path === 'values.schema.json');
    if (!schema || ValueSchema.read(schema.read()).provenance.digest !== file.schema.digest)
      blocked();
    project(archive, file.path + '.timonel-projection/', 0);
  }
  assertPortableChartPaths(files);
  return Object.freeze(files);
}

import { ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { ImportedChart } from '../importer/imported-chart.js';
import type { ChartLock } from '../registry/lock.js';
import { validLocation } from '../registry/closure.js';
import type { SchemaProvenance } from '../type-system/schema-model.js';
import { sha256, type ContentDigest } from './digest.js';
import { visitNativeCharts } from './dependencies.js';
import { projectPathSegments } from './filesystem.js';

/** An opaque original dependency archive with immutable provenance. */
export interface ImportedChartFile {
  /** Portable chart-relative archive path. */
  readonly path: string;
  /** Exact digest of the original gzip-compressed archive. */
  readonly digest: ContentDigest;
  /** Verified source and complete transitive dependency lock. */
  readonly lock: ChartLock;
  /** Immutable schema and supplemental-contract evidence used for validation. */
  readonly schema: SchemaProvenance;
  /** Return a defensive copy of the exact original archive. */
  read(): Uint8Array;
  /** Return original OCI manifest bytes if present. */
  readManifest(): Uint8Array | undefined;
}

function blocked(): never {
  throw new TimonelError('CHART_IMPORTED_VALUES_BLOCKED');
}

/** Check the explicit configuration supported by this composition stage. */
async function validateConfiguration(root: ChartDefinition): Promise<void> {
  const imported = new Map<ChartDefinition, boolean>();
  function containsExternal(chart: ChartDefinition): boolean {
    const cached = imported.get(chart);
    if (cached !== undefined) return cached;
    const result = chart.dependencies.some(
      (dep) =>
        ImportedChart.is(dep.chart) ||
        (ChartDefinition.is(dep.chart) && containsExternal(dep.chart)),
    );
    imported.set(chart, result);
    return result;
  }
  const pending: { chart: ImportedChart; values: object }[] = [];
  const checked = new Set<ChartDefinition>();
  visitNativeCharts(root, (definition) => {
    if (checked.has(definition) || !containsExternal(definition)) return;
    checked.add(definition);
    // Helm coalesces globals and ancestor overrides, and import-values can
    // introduce values into sibling dependencies. Do not approximate that
    // behavior until the overlay stage validates the effective inputs.
    if (
      Object.hasOwn(definition.values, 'global') ||
      definition.dependencies.some((dep) => dep.importValues?.length)
    )
      blocked();
    for (const dep of definition.dependencies) {
      const name = ChartDefinition.is(dep.chart) ? dep.chart.metadata.name : dep.chart.source.name;
      const identity = dep.alias ?? name;
      if (!Object.hasOwn(definition.values, identity)) continue;
      if (ChartDefinition.is(dep.chart)) {
        if (containsExternal(dep.chart)) blocked();
      } else {
        const values = definition.values[identity];
        if (
          dep.chart.lock.dependencies.length ||
          typeof values !== 'object' ||
          values === null ||
          Array.isArray(values)
        )
          blocked();
        const chart = dep.chart;
        pending.push({ chart, values });
      }
    }
  });
  for (const { chart, values } of pending) {
    if (!(await chart.validate(values)).valid) blocked();
  }
}

/** @internal Validate and materialize imported archive entries without IO to origins. */
export async function importedDependencyFiles(
  root: ChartDefinition,
): Promise<readonly ImportedChartFile[]> {
  await validateConfiguration(root);
  const files: ImportedChartFile[] = [];
  const checked = new Map<
    ImportedChart,
    { archive: Uint8Array; manifest: Uint8Array | undefined }
  >();
  const placements: { chart: ImportedChart; path: string }[] = [];
  let bytes = 0;
  visitNativeCharts(root, (definition, directory) => {
    const seen = new Set<ImportedChart>();
    for (const dep of definition.dependencies) {
      if (!ImportedChart.is(dep.chart) || seen.has(dep.chart)) continue;
      seen.add(dep.chart);
      const location = 'charts/' + dep.chart.source.name + '-' + dep.chart.source.version + '.tgz';
      if (!validLocation(location, 'archive')) throw new TimonelError('INVALID_INPUT');
      const path = directory + location;
      projectPathSegments(path);
      if (placements.length >= 10_000) throw new TimonelError('CHART_ARCHIVE_LIMIT');
      placements.push({ chart: dep.chart, path });
    }
  });
  for (const { chart, path } of placements) {
    let verified = checked.get(chart);
    if (verified === undefined) {
      const archive = chart.readArchive();
      const manifest = chart.readManifest();
      await chart.lock.verify(archive, manifest);
      verified = { archive, manifest };
      checked.set(chart, verified);
    }
    const { archive, manifest } = verified;
    bytes += archive.byteLength + (manifest?.byteLength ?? 0);
    if (bytes > 128 * 1024 * 1024) throw new TimonelError('CHART_ARCHIVE_LIMIT');
    const digest = sha256(archive);
    if (digest !== chart.source.digest) throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
    files.push(
      Object.freeze({
        path,
        digest,
        lock: chart.lock,
        schema: chart.schema.provenance,
        read: () => Buffer.from(archive),
        readManifest: () => (manifest === undefined ? undefined : Buffer.from(manifest)),
      }),
    );
  }
  return Object.freeze(files);
}

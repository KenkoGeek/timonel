import { stringify } from 'yaml';
import { PackagingBudget } from './packaging-budget.js';
import { assertPortableChartPaths } from './portable-paths.js';
import { ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import type { ChartValues } from '../contracts/chart-values.js';
import { ImportedChart } from '../importer/imported-chart.js';
import { readNativeSchemaDocument } from '../type-system/schema.js';
import { assertOfflineSchema } from '../integrations/helm/offline-schema.js';
import { collectNativeHelpers, nativeHelperFile } from './templates/native-helpers.js';
import { appendIgnoreFiles, dependencyMetadata, packagingFiles } from './packaging.js';

/** One generated chart file; relative path is rooted at the chart directory. */
export interface NativeChartFile {
  /** Portable path within the artifact, never a host filesystem path. */
  readonly path: string;
  /** Serialized chart data. */
  readonly content: string;
}

function serialize(value: object): string {
  return stringify(value, {
    aliasDuplicateObjects: false,
    lineWidth: 0,
    sortMapEntries: true,
    defaultStringType: 'QUOTE_DOUBLE',
    defaultKeyType: 'QUOTE_DOUBLE',
    doubleQuotedAsJSON: true,
  });
}

function visit(
  chart: ChartDefinition,
  directory: string,
  onChart: (chart: ChartDefinition, directory: string) => void,
  ancestors: Set<ChartDefinition>,
): void {
  if (ancestors.has(chart) || ancestors.size >= 128) throw new TimonelError('INVALID_INPUT');
  ancestors.add(chart);
  try {
    onChart(chart, directory);
    const seen = new Set<ChartDefinition>();
    for (const dependency of chart.dependencies) {
      if (!ChartDefinition.is(dependency.chart) || seen.has(dependency.chart)) continue;
      seen.add(dependency.chart);
      visit(
        dependency.chart,
        directory + 'charts/' + dependency.chart.metadata.name + '/',
        onChart,
        ancestors,
      );
    }
  } finally {
    ancestors.delete(chart);
  }
}

/** @internal Visit each physical native chart location, once per parent. */
export function visitNativeCharts(
  root: ChartDefinition,
  onChart: (chart: ChartDefinition, directory: string) => void,
): void {
  if (!ChartDefinition.is(root)) throw new TimonelError('INVALID_INPUT');
  let occurrences = 0;
  visit(
    root,
    '',
    (chart, directory) => {
      if (++occurrences > 10_000) throw new TimonelError('CHART_ARCHIVE_LIMIT');
      onChart(chart, directory);
    },
    new Set(),
  );
}

/**
 * Compile native chart metadata/defaults and vendored child definitions into
 * deterministic in-memory Chart.yaml, values.yaml and declared helper files.
 *
 * @param chart - Root native chart definition.
 * @returns Immutable files, including each distinct native child per parent.
 * @throws TimonelError for mixed or schema-bound definitions; use the asynchronous file compiler.
 * @remarks No disk writes, cluster access, fetching, or template evaluation.
 * Resource emission and packaging are separate compiler stages.
 */
export function compileChartDefinitions(chart: ChartDefinition): readonly NativeChartFile[] {
  visitNativeCharts(chart, (definition) => {
    if (definition.valuesSchema !== undefined)
      throw new TimonelError('CHART_SCHEMA_VALIDATION_REQUIRED');
    if (definition.dependencies.some((dependency) => ImportedChart.is(dependency.chart)))
      throw new TimonelError('CHART_MIXED_FILES_REQUIRED');
  });
  return compileChartMetadata(chart);
}

/** @internal Serialize native metadata for both native-only and mixed trees. */
export function compileChartMetadata(
  chart: ChartDefinition,
  rootValues: ChartValues = chart.values,
): readonly NativeChartFile[] {
  const files: NativeChartFile[] = [];
  const budget = new PackagingBudget();
  function add(...entries: NativeChartFile[]): void {
    for (const file of entries) {
      budget.add(Buffer.byteLength(file.content, 'utf8'));
      files.push(file);
    }
  }
  const definitions = new Set<ChartDefinition>();
  const placements: { chart: ChartDefinition; directory: string }[] = [];
  visitNativeCharts(chart, (definition, directory) => {
    definitions.add(definition);
    placements.push({ chart: definition, directory });
  });
  const helpers = collectNativeHelpers(definitions);
  const crdNames = new Set<string>();
  visitNativeCharts(chart, (definition, directory) => {
    add(
      Object.freeze({
        path: directory + 'Chart.yaml',
        content: serialize({
          apiVersion: 'v2',
          ...definition.metadata,
          type: definition.kind === 'library' ? 'library' : 'application',
          ...(definition.dependencies.length
            ? { dependencies: definition.dependencies.map(dependencyMetadata) }
            : {}),
        }),
      }),
      Object.freeze({
        path: directory + 'values.yaml',
        content: serialize(directory === '' ? rootValues : definition.values),
      }),
    );
    if (definition.valuesSchema !== undefined) {
      const content = readNativeSchemaDocument(definition.valuesSchema);
      assertOfflineSchema(Buffer.from(content, 'utf8'));
      add(Object.freeze({ path: directory + 'values.schema.json', content }));
    }
    for (const file of packagingFiles(definition)) {
      if (file.path.startsWith('crds/')) {
        if (crdNames.has(file.path)) throw new TimonelError('CHART_FILE_COLLISION');
        crdNames.add(file.path);
      }
      add(Object.freeze({ path: directory + file.path, content: file.content }));
    }
    const helperFile = nativeHelperFile(definition, helpers);
    if (helperFile !== undefined)
      add(
        Object.freeze({
          path: directory + helperFile.path,
          content: helperFile.content,
        }),
      );
  });
  appendIgnoreFiles(files, placements, budget);
  assertPortableChartPaths(files);
  return Object.freeze(files);
}

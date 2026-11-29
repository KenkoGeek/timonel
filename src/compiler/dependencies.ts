import { stringify } from 'yaml';
import { ChartDefinition, type NativeDependency } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';

/** One generated chart file; relative path is rooted at the chart directory. */
export interface NativeChartFile {
  /** Portable path within the artifact, never a host filesystem path. */
  readonly path: string;
  /** Serialized chart data. */
  readonly content: string;
}

function metadataForDependency(dependency: NativeDependency) {
  return {
    name: dependency.chart.metadata.name,
    version: dependency.chart.metadata.version,
    repository: '',
    ...(dependency.alias === undefined ? {} : { alias: dependency.alias }),
    ...(dependency.conditions?.length ? { condition: dependency.conditions.join(',') } : {}),
    ...(dependency.tags?.length ? { tags: dependency.tags } : {}),
    ...(dependency.importValues?.length ? { 'import-values': dependency.importValues } : {}),
  };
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

function appendChart(
  chart: ChartDefinition,
  directory: string,
  files: NativeChartFile[],
  ancestors: Set<ChartDefinition>,
): void {
  if (ancestors.has(chart) || ancestors.size >= 128) throw new TimonelError('INVALID_INPUT');
  ancestors.add(chart);
  try {
    files.push(
      Object.freeze({
        path: directory + 'Chart.yaml',
        content: serialize({
          apiVersion: 'v2',
          ...chart.metadata,
          type: chart.kind === 'library' ? 'library' : 'application',
          ...(chart.dependencies.length
            ? { dependencies: chart.dependencies.map(metadataForDependency) }
            : {}),
        }),
      }),
    );
    files.push(
      Object.freeze({ path: directory + 'values.yaml', content: serialize(chart.values) }),
    );
    const seen = new Set<ChartDefinition>();
    for (const dependency of chart.dependencies) {
      if (seen.has(dependency.chart)) continue;
      seen.add(dependency.chart);
      appendChart(
        dependency.chart,
        directory + 'charts/' + dependency.chart.metadata.name + '/',
        files,
        ancestors,
      );
    }
  } finally {
    ancestors.delete(chart);
  }
}

/**
 * Compile native chart metadata/defaults and vendored child definitions into
 * deterministic in-memory Chart.yaml and values.yaml files.
 *
 * @param chart - Root native chart definition.
 * @returns Immutable files, including each distinct native child per parent.
 * @remarks No disk writes, cluster access, fetching, or template evaluation.
 * Resource emission and packaging are separate compiler stages.
 */
export function compileChartDefinitions(chart: ChartDefinition): readonly NativeChartFile[] {
  if (!ChartDefinition.is(chart)) throw new TimonelError('INVALID_INPUT');
  const files: NativeChartFile[] = [];
  appendChart(chart, '', files, new Set());
  return Object.freeze(files);
}

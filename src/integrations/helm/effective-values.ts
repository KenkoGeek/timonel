import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { ChartDefinition } from '../../contracts/chart.js';
import { CapabilityProfile } from '../../contracts/capabilities.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import { visitNativeCharts, type NativeChartFile } from '../../compiler/dependencies.js';
import { projectPathSegments } from '../../compiler/filesystem.js';
import { assertPortableChartPaths } from '../../compiler/portable-paths.js';
import { ImportedChart } from '../../importer/imported-chart.js';
import { HelmEngine } from './engine.js';
import { projectImportedValues } from './imported-values-projection.js';
import type { ImportedChartFile } from '../../compiler/imported-dependencies.js';

const MAX_METADATA_BYTES = 128 * 1024 * 1024;
const MAX_LOGICAL_CHARTS = 10_000;

/** @internal Bound the logical expansion of the entire pinned dependency tree. */
export function assertEffectiveValuesTree(root: ChartDefinition): void {
  if (root.kind === 'library') throw new TimonelError('CHART_NATIVE_VALUES_BLOCKED');
  visitNativeCharts(root, () => {});
  // Helm expands aliases into separate logical dependencies. A compact
  // physical tree can still expand exponentially during coalescing.
  const counts = new Map<ChartDefinition, number>();
  function count(chart: ChartDefinition): number {
    const cached = counts.get(chart);
    if (cached !== undefined) return cached;
    let total = 1;
    for (const dependency of chart.dependencies) {
      const child = dependency.chart;
      total += ImportedChart.is(child) ? 1 + child.lock.dependencies.length : count(child);
      if (total > MAX_LOGICAL_CHARTS) throw new TimonelError('CHART_ARCHIVE_LIMIT');
    }
    counts.set(chart, total);
    return total;
  }
  count(root);
}

/**
 * @internal Ask the exact certified Helm engine to validate effective values
 * after dependency selection, imports and coalescing. No author templates,
 * static resources, hooks, plugins, remote dependency updates or cluster access.
 */
export async function validateEffectiveValues(
  root: ChartDefinition,
  metadata: readonly NativeChartFile[],
  imported: readonly ImportedChartFile[],
  executable: string,
  capabilities?: CapabilityProfile,
): Promise<void> {
  if (
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.includes('\0') ||
    (capabilities !== undefined && !CapabilityProfile.is(capabilities))
  )
    throw new TimonelError('INVALID_INPUT');
  assertEffectiveValuesTree(root);
  const importedMetadata = await projectImportedValues(imported);
  const projected = [
    ...metadata
      .filter((file) =>
        /^(?:charts\/[^/]+\/)*(?:Chart\.yaml|Chart\.lock|values\.yaml|values\.schema\.json)$/.test(
          file.path,
        ),
      )
      .map((file) => ({ path: file.path, content: Buffer.from(file.content, 'utf8') })),
    ...importedMetadata,
  ];
  assertPortableChartPaths(projected);
  let bytes = 0;
  for (const file of projected) {
    bytes += file.content.byteLength;
    if (bytes > MAX_METADATA_BYTES) throw new TimonelError('CHART_ARCHIVE_LIMIT');
  }
  const engine = await HelmEngine.verify(executable);
  const staging = await mkdtemp(join(tmpdir(), 'timonel-values-'));
  let failure: unknown;
  let failed = false;
  try {
    const chartPath = join(staging, 'chart');
    for (const file of projected) {
      const target = join(chartPath, ...projectPathSegments(file.path));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, file.content, { mode: 0o600, flag: 'wx' });
    }
    const env = {
      HOME: staging,
      USERPROFILE: staging,
      XDG_CACHE_HOME: join(staging, 'cache'),
      XDG_CONFIG_HOME: join(staging, 'config'),
      XDG_DATA_HOME: join(staging, 'data'),
      HELM_CACHE_HOME: join(staging, 'helm-cache'),
      HELM_CONFIG_HOME: join(staging, 'helm-config'),
      HELM_DATA_HOME: join(staging, 'helm-data'),
      HELM_PLUGINS: join(staging, 'plugins'),
      HELM_NO_PLUGINS: '1',
      KUBECONFIG: join(staging, 'no-kubeconfig'),
    };
    try {
      await engine.run({
        args: [
          'template',
          'timonel-values',
          chartPath,
          '--dry-run=client',
          '--color=never',
          ...(capabilities?.templateArgs() ?? []),
        ],
        env,
        cwd: staging,
      });
    } catch (error) {
      // Raw Helm output may contain secret values. Preserve only a fixed
      // classification; process/engine integrity and timeout failures remain distinct.
      if (error instanceof TimonelError && error.diagnostic.code === 'HELM_PROCESS_FAILED')
        throw new TimonelError('CHART_NATIVE_VALUES_BLOCKED');
      throw error;
    }
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await rm(staging, { recursive: true, force: true });
  } catch {
    throw new TimonelError('INCOMPLETE_EVIDENCE');
  }
  if (failed) throw failure;
}

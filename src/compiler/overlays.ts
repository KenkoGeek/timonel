import { ChartDefinition } from '../contracts/chart.js';
import { snapshotValues, type ChartValue, type ChartValues } from '../contracts/chart-values.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { ImportedChart } from '../importer/imported-chart.js';
import { validateValues } from '../type-system/validate.js';

function blocked(): never {
  throw new TimonelError('CHART_IMPORTED_VALUES_BLOCKED');
}

/** @internal Identify data tables, never arrays or null. */
function mapping(value: ChartValue | undefined): value is ChartValues {
  return (
    value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
  );
}

/** @internal Read only own data properties, including unusual YAML keys. */
function own(values: ChartValues, key: string): ChartValue | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

// Higher-level authored values win. Preserve null as data at this stage;
// imported null/deletion semantics require a separate effective-values proof.
function merge(lower: ChartValues, higher: ChartValues, depth = 0): ChartValues {
  if (depth > 128) throw new TimonelError('INVALID_INPUT');
  const entries = new Map(Object.entries(lower));
  for (const [key, value] of Object.entries(higher)) {
    const previous = entries.get(key);
    entries.set(
      key,
      mapping(previous) && mapping(value) ? merge(previous, value, depth + 1) : value,
    );
  }
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * @internal Snapshot a compile-time root values overlay and combine it with the
 * native chart defaults. Maps merge; arrays and scalars replace.
 * This is not a Helm CLI values-file parser or a deploy-time override.
 */
export function overlayRoot(root: ChartDefinition, overlay: ChartValues | undefined): ChartValues {
  if (!ChartDefinition.is(root)) throw new TimonelError('INVALID_INPUT');
  return overlay === undefined
    ? root.values
    : snapshotValues(merge(root.values, snapshotValues(overlay)));
}

function hasNullOverride(values: ChartValues): boolean {
  return Object.values(values).some(
    (value) => value === null || (mapping(value) && hasNullOverride(value)),
  );
}

// Helm 4.3.2 coalesceGlobals copies scalars from the parent over the
// child and merges tables top-down. Keep parent precedence. Conflicting
// table/scalar shapes are rejected instead of reproducing warning-and-skip.
// See pkg/chart/common/util/coalesce.go at v4.3.2.
function inheritedGlobals(parent: ChartValues, child: ChartValues, depth = 0): ChartValues {
  if (depth > 128) throw new TimonelError('INVALID_INPUT');
  const entries = new Map(Object.entries(child));
  for (const [key, value] of Object.entries(parent)) {
    const existing = entries.get(key);
    if (existing !== undefined && mapping(existing) !== mapping(value)) blocked();
    entries.set(
      key,
      mapping(existing) && mapping(value) ? inheritedGlobals(value, existing, depth + 1) : value,
    );
  }
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * @internal Validate schema-bound native inputs and explicitly configured
 * imported dependencies per logical occurrence, including inherited globals.
 * No upstream defaults, effective Helm coalescing or dependency enablement.
 */
export async function validateAuthoredConfiguration(
  root: ChartDefinition,
  rootValues: ChartValues,
): Promise<void> {
  const memo = new Map<ChartDefinition, boolean>();
  function requiresValidation(chart: ChartDefinition, depth = 0): boolean {
    if (depth >= 128) throw new TimonelError('INVALID_INPUT');
    const cached = memo.get(chart);
    if (cached !== undefined) return cached;
    const result =
      chart.valuesSchema !== undefined ||
      chart.dependencies.some(
        (dependency) =>
          ImportedChart.is(dependency.chart) ||
          (ChartDefinition.is(dependency.chart) && requiresValidation(dependency.chart, depth + 1)),
      );
    memo.set(chart, result);
    return result;
  }

  let occurrences = 0;
  async function visit(chart: ChartDefinition, values: ChartValues, depth: number): Promise<void> {
    if (depth >= 128 || ++occurrences > 10_000) throw new TimonelError('CHART_ARCHIVE_LIMIT');
    if (!requiresValidation(chart)) return;
    if (
      chart.valuesSchema !== undefined &&
      !(await validateValues(chart.valuesSchema, values)).valid
    )
      throw new TimonelError('CHART_NATIVE_VALUES_BLOCKED');
    // Import-values can modify defaults and sibling inputs after enablement.
    if (chart.dependencies.some((dependency) => dependency.importValues?.length)) blocked();
    const global = own(values, 'global');
    if (global !== undefined && (!mapping(global) || hasNullOverride(global))) blocked();
    for (const dependency of chart.dependencies) {
      const child = dependency.chart;
      const native = ChartDefinition.is(child);
      if (native && !requiresValidation(child)) continue;
      const name = native ? child.metadata.name : child.source.name;
      const supplied = own(values, dependency.alias ?? name);
      if (supplied !== undefined && !mapping(supplied)) blocked();
      let configured = supplied ?? {};
      if (global !== undefined) {
        const childGlobal = own(configured, 'global');
        if (childGlobal !== undefined && !mapping(childGlobal)) blocked();
        configured = merge(configured, { global: inheritedGlobals(global, childGlobal ?? {}) });
      }
      if (native) {
        // Reject nulls instead of confusing authoring merge with Helm deletion.
        if (hasNullOverride(configured)) blocked();
        await visit(child, merge(child.values, configured), depth + 1);
      } else if (supplied !== undefined || global !== undefined) {
        if (child.lock.dependencies.length || hasNullOverride(configured)) blocked();
        if (!(await child.validate(configured)).valid) blocked();
      }
    }
  }
  await visit(root, rootValues, 0);
}

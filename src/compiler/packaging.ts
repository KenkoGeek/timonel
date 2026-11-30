import { stringify } from 'yaml';
import { IgnoreBudget, type PackagingBudget } from './packaging-budget.js';
import type { ChartDefinition, ChartDependency } from '../contracts/chart.js';
import { ImportedChart } from '../importer/imported-chart.js';
import { readStaticCrd } from '../contracts/static-crd.js';
import { readExpression } from '../contracts/expressions.js';
import type { NativeChartFile } from './dependencies.js';
import { sha256 } from './digest.js';
import { serializeNoteText } from './templates/serialize.js';

/** @internal Match Helm v4.3.2 Dependency's Go JSON field order and omitempty. */
export function dependencyMetadata(dependency: ChartDependency) {
  const metadata = ImportedChart.is(dependency.chart)
    ? dependency.chart.source
    : dependency.chart.metadata;
  return {
    name: metadata.name,
    version: metadata.version,
    repository: '',
    ...(dependency.conditions?.length ? { condition: dependency.conditions.join(',') } : {}),
    ...(dependency.tags?.length ? { tags: dependency.tags } : {}),
    ...(dependency.importValues?.length
      ? {
          'import-values': dependency.importValues.map((value) =>
            typeof value === 'string' ? value : { child: value.child, parent: value.parent },
          ),
        }
      : {}),
    ...(dependency.alias === undefined ? {} : { alias: dependency.alias }),
  };
}

// encoding/json Marshal escapes HTML-sensitive codepoints and line separators.
// Dependency object property order is deliberately not canonical key sorting.
function goJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/** @internal Helm lock for exact already-vendored dependency declarations. */
export function dependencyLock(dependencies: readonly ChartDependency[]): string | undefined {
  if (dependencies.length === 0) return undefined;
  const requirements = dependencies.map(dependencyMetadata);
  const locked = requirements.map(({ name, version, repository }) => ({
    name,
    version,
    repository,
  }));
  return stringify(
    {
      dependencies: locked,
      digest: sha256(goJson([requirements, locked])),
      // Stable, explicit epoch rather than a nondeterministic generation timestamp.
      generated: '1970-01-01T00:00:00Z',
    },
    { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'QUOTE_DOUBLE', lineWidth: 0 },
  );
}

/** @internal Lower only typed packaging inputs at compiler-owned paths. */
export function packagingFiles(chart: ChartDefinition): readonly NativeChartFile[] {
  const files: NativeChartFile[] = [];
  const lock = dependencyLock(chart.dependencies);
  if (lock !== undefined) files.push({ path: 'Chart.lock', content: lock });
  if (chart.packaging.notes.length)
    files.push({
      path: 'templates/NOTES.txt',
      content: chart.packaging.notes
        .map((note) => serializeNoteText(readExpression(note)))
        .join(''),
    });
  for (const crd of chart.packaging.crds) {
    const entry = readStaticCrd(crd);
    files.push({ path: 'crds/' + entry.name + '.yaml', content: entry.content });
  }
  for (const asset of chart.packaging.assets)
    files.push({ path: 'assets/' + asset.path, content: asset.content });
  return Object.freeze(files.map((file) => Object.freeze(file)));
}

/** @internal Lift each exact native ignore rule into every physical ancestor.
 * Helm's directory loader reads only the root .helmignore, not child rules.
 * A packaged archive is not filtered again. */
export function appendIgnoreFiles(
  files: NativeChartFile[],
  placements: readonly { readonly directory: string; readonly chart: ChartDefinition }[],
  budget: PackagingBudget,
): void {
  const ignoreBudget = new IgnoreBudget();
  const rules = new Map<string, Set<string>>();
  for (const { directory, chart } of placements) {
    if (!chart.packaging.ignoreAssets.length) continue;
    // The compiler owns this path; each native child path is charts/<name>/.
    const parts = directory.split('/').filter(Boolean);
    for (let depth = 0; depth <= parts.length; depth += 2) {
      const ancestor = parts.slice(0, depth).join('/');
      const prefix = ancestor === '' ? '' : ancestor + '/';
      const relative = directory.slice(prefix.length);
      const target = rules.get(prefix) ?? new Set<string>();
      for (const asset of chart.packaging.ignoreAssets) {
        const path = relative + 'assets/' + asset;
        if (!target.has(path)) {
          ignoreBudget.add(path);
          target.add(path);
        }
      }
      rules.set(prefix, target);
    }
  }
  for (const [prefix, paths] of rules) {
    const content = [...paths].sort().join('\n') + '\n';
    budget.add(Buffer.byteLength(content, 'utf8'));
    files.push(Object.freeze({ path: prefix + '.helmignore', content }));
  }
}

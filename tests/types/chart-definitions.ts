import {
  ChartDefinition,
  compileChartDefinitions,
  type ChartKind,
  type ChartOptions,
  type ChartValues,
  type NativeDependency,
  type NativeChartFile,
} from 'timonel';

const values = {
  global: { region: 'eu' },
  enabled: false,
  count: 0,
  items: ['a', null],
} satisfies ChartValues;
const child = new ChartDefinition({
  kind: 'library',
  metadata: { name: 'helpers', version: '1.0.0' },
});
const dependency = {
  chart: child,
  alias: 'common',
  conditions: ['common.enabled'],
  tags: ['optional'],
  importValues: ['defaults', { child: 'settings', parent: '.' }],
} satisfies NativeDependency;
const options = {
  kind: 'umbrella',
  metadata: { name: 'fleet', version: '4.0.0' },
  values,
  dependencies: [dependency],
} satisfies ChartOptions;
const chart = new ChartDefinition(options);
const files: readonly NativeChartFile[] = compileChartDefinitions(chart);
const kind: ChartKind = chart.kind;
void kind;
// @ts-expect-error The supported authoring roles are closed.
const unsupported: ChartKind = 'operator';
void unsupported;
// @ts-expect-error A string cannot be used as a native child definition.
const wrongChild: NativeDependency = { chart: 'helpers' };
void wrongChild;
// @ts-expect-error Conditions must be an ordered list of paths.
const wrongConditions: NativeDependency = { chart: child, conditions: 'common.enabled' };
void wrongConditions;
// @ts-expect-error Import mappings need a parent path.
const wrongImport: NativeDependency = { chart: child, importValues: [{ child: 'settings' }] };
void wrongImport;
// @ts-expect-error Chart defaults are data, not executable functions.
const wrongValues: ChartValues = { calculate: () => 42 };
void wrongValues;
// @ts-expect-error Metadata fields cannot be mutated.
chart.metadata.name = 'changed';
// @ts-expect-error Values snapshots are readonly.
chart.values.enabled = true;
// @ts-expect-error Compiler result cannot be extended.
files.push({ path: 'unexpected', content: '' });
// @ts-expect-error Raw YAML is not an authoring input.
new ChartDefinition('apiVersion: v2');

// @ts-expect-error A structurally similar object has not been constructed and validated.
const forged: ChartDefinition = {
  kind: 'application',
  metadata: { name: 'fake', version: '1.0.0' },
  values: {},
  dependencies: [],
};
void forged;

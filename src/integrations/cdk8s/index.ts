import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { stringify } from 'yaml';
import { snapshotMapping } from '../../contracts/chart-values.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import type { NativeChartFile } from '../../compiler/dependencies.js';

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/**
 * Synthesize the caller's existing cdk8s chart into a Helm template file.
 *
 * @param chart - A real cdk8s Chart within an existing App.
 * @returns Immutable resource files in upstream synthesis order; an empty chart
 * emits no files.
 * @throws TimonelError for invalid scope, synthesis failure or invalid data.
 * @remarks Uses the native Chart.toJson() API, including upstream resolution,
 * validation, and dependency ordering. Does not create an App, a Chart, or
 * resources, nor mutate the cluster or write files. Nested/sibling charts are
 * synthesized separately. Static values remain data even if they contain
 * Go-template delimiters. Deferred resource fields are a separate IR stage.
 */
export function compileCdk8sChart(chart: Chart): readonly NativeChartFile[] {
  if (!Construct.isConstruct(chart) || !Chart.isChart(chart)) return invalid();
  let synthesized: unknown;
  try {
    if (!(App.of(chart) instanceof App)) return invalid();
  } catch {
    return invalid();
  }
  try {
    synthesized = chart.toJson();
  } catch {
    throw new TimonelError('OPERATION_FAILED');
  }

  if (!Array.isArray(synthesized)) return invalid();
  const documents: string[] = [];
  for (const candidate of synthesized) {
    const resource = snapshotMapping(candidate);
    if (
      typeof resource.apiVersion !== 'string' ||
      !resource.apiVersion ||
      typeof resource.kind !== 'string' ||
      !resource.kind ||
      resource.metadata === undefined
    )
      return invalid();
    const metadata = snapshotMapping(resource.metadata);
    const name = metadata.name;
    const generateName = metadata.generateName;
    if (
      !(typeof name === 'string' && name.length > 0) &&
      !(typeof generateName === 'string' && generateName.length > 0)
    )
      return invalid();

    const yaml = stringify(resource, {
      aliasDuplicateObjects: false,
      lineWidth: 0,
      sortMapEntries: true,
      defaultStringType: 'QUOTE_DOUBLE',
      defaultKeyType: 'QUOTE_DOUBLE',
      doubleQuotedAsJSON: true,
    });
    // Helm parses actions before evaluating them. Emit the entire static
    // document as an escaped Go string argument; embedded delimiters cannot
    // become new template actions, including in keys or multiline payloads.
    documents.push('{{ print ' + JSON.stringify(yaml) + ' }}');
  }
  if (!documents.length) return Object.freeze([]);
  return Object.freeze([
    Object.freeze({ path: 'templates/resources.yaml', content: documents.join('\n---\n') + '\n' }),
  ]);
}

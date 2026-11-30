import { App, Chart, type ApiObject } from 'cdk8s';
import { assertTypedResources } from './compat/admission.js';
import { assertTypedBuiltinManifest } from './compat/untyped-regions.js';
import { types } from 'node:util';
import { Construct } from 'constructs';
import { stringify } from 'yaml';
import { renderBoundConfigMap } from './config-map.js';
import { customResourceAdmission } from './custom-resource.js';
import type { ValueSchema } from '../../type-system/schema.js';
import { validateValues } from '../../type-system/validate.js';
import { snapshotMapping, type ChartValues } from '../../contracts/chart-values.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import type { NativeChartFile } from '../../compiler/dependencies.js';
import type { HelperRegistry } from '../../compiler/templates/serialize.js';
import { renderConditionalResource } from './resource-condition.js';
import { applyHookAnnotations } from '../../compiler/lifecycle.js';
import { assertKubernetesResource, assertBuiltinApiAvailable } from '../kubernetes/schema.js';
import type { CapabilityProfile } from '../../contracts/capabilities.js';

// Capture upstream synthesis rather than dispatching to caller overrides.
const synthesizeChart = Chart.prototype.toJson;

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function identity(apiVersion: unknown, kind: unknown, name: unknown, namespace: unknown): string {
  if (
    typeof apiVersion !== 'string' ||
    !apiVersion ||
    typeof kind !== 'string' ||
    !kind ||
    typeof name !== 'string' ||
    !name ||
    (namespace !== undefined && typeof namespace !== 'string')
  )
    return invalid();
  return JSON.stringify([apiVersion, kind, name, namespace ?? null]);
}

/**
 * Synthesize the caller's existing cdk8s chart into a Helm template file.
 *
 * @param chart - A real cdk8s Chart within an existing App.
 * @returns Immutable resource files in upstream synthesis order; an empty chart
 * emits no files.
 * @throws TimonelError for invalid scope, synthesis failure or invalid data.
 * @remarks Uses the upstream Chart.prototype.toJson implementation, not caller
 * overrides, including upstream resolution,
 * validation, and dependency ordering. Does not create an App, a Chart, or
 * resources, nor mutate the cluster or write files. Nested/sibling charts are
 * synthesized separately. Static values remain data even if they contain
 * Go-template delimiters. Registered custom resources are checked using the
 * bounded schema validator before output is returned. Explicit ConfigMap
 * data bindings preserve deferred Helm string expressions.
 */
export async function compileCdk8sChart(chart: Chart): Promise<readonly NativeChartFile[]> {
  return compileCdk8sResources(chart, new Map());
}

/** @internal Synthesize native resources with verified chart-wide helper ownership. */
export async function compileCdk8sResources(
  chart: Chart,
  registry: HelperRegistry,
  capabilities?: CapabilityProfile,
): Promise<readonly NativeChartFile[]> {
  if (
    types.isProxy(chart) ||
    !(chart instanceof Chart) ||
    !Construct.isConstruct(chart) ||
    !Chart.isChart(chart)
  )
    return invalid();
  let synthesized: unknown;
  try {
    if (!(App.of(chart) instanceof App)) return invalid();
  } catch {
    return invalid();
  }
  const before = assertTypedResources(chart);
  try {
    synthesized = synthesizeChart.call(chart);
  } catch {
    throw new TimonelError('OPERATION_FAILED');
  }

  const after = assertTypedResources(chart);
  const beforeSet = new Set(before);
  if (
    after.length !== before.length ||
    after.some((resource) => !beforeSet.has(resource)) ||
    !Array.isArray(synthesized) ||
    synthesized.length !== after.length
  )
    return invalid();
  const admitted = new Map<string, ApiObject>();
  for (const resource of after) {
    const custom = customResourceAdmission(resource);
    if (custom && (custom.apiVersion !== resource.apiVersion || custom.kind !== resource.kind))
      return invalid();
    const key = identity(
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.metadata.namespace,
    );
    if (admitted.has(key)) return invalid();
    admitted.set(key, resource);
  }
  const validations: {
    schema: ValueSchema;
    resource: ChartValues;
  }[] = [];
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
    const key = identity(resource.apiVersion, resource.kind, metadata.name, metadata.namespace);
    const source = admitted.get(key);
    if (source === undefined) return invalid();
    admitted.delete(key);
    const admission = customResourceAdmission(source);
    if (admission === undefined) {
      assertTypedBuiltinManifest(resource);
      assertBuiltinApiAvailable(source, capabilities);
    }
    const renderedResource = applyHookAnnotations(source, resource);
    assertKubernetesResource(source, renderedResource, capabilities);
    if (admission !== undefined)
      validations.push({ schema: admission.schema, resource: renderedResource });
    const bound = renderBoundConfigMap(source, renderedResource, registry);
    if (bound !== undefined) {
      documents.push(renderConditionalResource(source, '\n---\n' + bound + '\n'));
      continue;
    }
    const yaml = stringify(renderedResource, {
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
    documents.push(
      renderConditionalResource(source, '\n---\n{{ print ' + JSON.stringify(yaml) + ' }}\n'),
    );
  }
  if (admitted.size !== 0) return invalid();
  for (const { schema, resource } of validations) {
    const report = await validateValues(schema, resource);
    if (!report.valid) throw new TimonelError('INVALID_INPUT');
  }
  if (!documents.length) return Object.freeze([]);
  return Object.freeze([
    Object.freeze({ path: 'templates/resources.yaml', content: documents.join('') + '\n' }),
  ]);
}

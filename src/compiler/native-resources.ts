import { types } from 'node:util';
import type { Chart } from 'cdk8s';
import { Component } from '../contracts/voyage.js';
import type { CapabilityProfile } from '../contracts/capabilities.js';
import type { ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { compileCdk8sResources } from '../integrations/cdk8s/index.js';
import { collectNativeHelpers } from './templates/native-helpers.js';
import { visitNativeCharts, type NativeChartFile } from './dependencies.js';

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/** @internal Copy a dense list of explicitly registered native components. */
export function snapshotComponents(input: unknown): readonly Component[] {
  if (input === undefined) return Object.freeze([]);
  if (
    types.isProxy(input) ||
    !Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Array.prototype ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    invalid();
  const components: Component[] = [];
  const ids = new Set<string>();
  const definitions = new Set<ChartDefinition>();
  const resources = new Set<Chart>();
  for (let i = 0; i < input.length; i++) {
    const slot = Object.getOwnPropertyDescriptor(input, String(i));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    const value: unknown = slot.value;
    if (!Component.is(value) || ids.has(value.id) || definitions.has(value.chart)) invalid();
    if (value.ports.length !== 0) invalid();
    if (value.resources !== undefined) {
      if (resources.has(value.resources) || value.chart.kind === 'library') invalid();
      resources.add(value.resources);
    }
    ids.add(value.id);
    definitions.add(value.chart);
    components.push(value);
  }
  return Object.freeze(components);
}

/** @internal Match resources by definition identity, never by mutable names. */
export function nativeResourceEmitter(
  root: ChartDefinition,
  components: readonly Component[],
  capabilities?: CapabilityProfile,
): (chart: ChartDefinition) => Promise<readonly NativeChartFile[]> {
  const reachable = new Set<ChartDefinition>();
  visitNativeCharts(root, (chart) => reachable.add(chart));
  const helpers = collectNativeHelpers(reachable);
  const byDefinition = new Map<ChartDefinition, Chart>();
  for (const component of components) {
    if (!reachable.has(component.chart)) invalid();
    if (component.resources !== undefined) byDefinition.set(component.chart, component.resources);
  }
  return async (chart) => {
    const resources = byDefinition.get(chart);
    return resources === undefined
      ? Object.freeze([])
      : compileCdk8sResources(resources, helpers, capabilities);
  };
}

import type { ChartDefinition } from '../../contracts/chart.js';
import { readHelperDefinition, type HelperNode } from '../../contracts/template.js';
import { TimonelError } from '../../contracts/diagnostics.js';
import { serializeOwnedHelpers, type HelperRegistry } from './serialize.js';

/** @internal Reject global Helm name conflicts across distinct native chart owners. */
export function collectNativeHelpers(charts: Iterable<ChartDefinition>): HelperRegistry {
  const registry = new Map<string, HelperNode>();
  const owners = new Set<ChartDefinition>();
  for (const chart of charts) {
    if (owners.has(chart)) continue;
    owners.add(chart);
    for (const definition of chart.helpers) {
      const helper = readHelperDefinition(definition);
      if (registry.has(helper.name)) throw new TimonelError('INVALID_INPUT');
      registry.set(helper.name, helper);
    }
  }
  return registry;
}

/** @internal Compile only the named definitions owned by the supplied chart. */
export function nativeHelperFile(chart: ChartDefinition, registry: HelperRegistry) {
  return chart.helpers.length === 0
    ? undefined
    : Object.freeze({
        path: 'templates/_timonel-helpers.tpl',
        content: serializeOwnedHelpers(chart.helpers.map(readHelperDefinition), registry),
      });
}

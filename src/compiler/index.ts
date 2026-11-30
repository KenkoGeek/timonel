import { types } from 'node:util';
import { CapabilityProfile } from '../contracts/capabilities.js';
import { ChartDefinition } from '../contracts/chart.js';
import type { ChartValues } from '../contracts/chart-values.js';
import type { Component } from '../contracts/voyage.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { compileChartFiles, type ChartFile } from './chart.js';

/** Explicit inputs to the pure chart-file compilation stage. */
export interface CompileOptions {
  /** Declared assumptions for subsequent client-only Helm rendering. */
  readonly capabilities: CapabilityProfile;
  /** Optional root-level compile-time environment values. */
  readonly overlay?: ChartValues;
  /** Explicit native resource associations; components must belong to the root tree and have no ports. */
  readonly components?: readonly Component[];
}

/** Immutable in-memory compilation result, before BuildArtifact publication. */
export interface CompiledChart {
  /** Chart files sorted by portable path, including verified opaque archives. */
  readonly files: readonly ChartFile[];
  /** Declared render assumptions retained separately from chart bytes. */
  readonly capabilities: CapabilityProfile;
}

function checkOptions(options: CompileOptions): void {
  if (typeof options !== 'object' || options === null || types.isProxy(options))
    throw new TimonelError('INVALID_INPUT');
  const prototype: unknown = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) throw new TimonelError('INVALID_INPUT');
  for (const key of Reflect.ownKeys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (
      (key !== 'capabilities' && key !== 'overlay' && key !== 'components') ||
      !descriptor?.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    )
      throw new TimonelError('INVALID_INPUT');
  }
  if (!Object.hasOwn(options, 'capabilities') || !CapabilityProfile.is(options.capabilities))
    throw new TimonelError('INVALID_INPUT');
}

/**
 * Compile a validated chart definition with explicit render assumptions.
 * @param root - Native root definition with optional pinned imported dependencies.
 * @param options - Required capability profile, optional environment overlay and native resource associations.
 * @returns Immutable chart-file result and the exact declared capability profile.
 * @throws TimonelError for invalid inputs, unsupported dependency configuration,
 * schema validation failures or artifact collisions.
 * @remarks No cluster discovery, filesystem publication, template evaluation
 * or BuildArtifact creation. Native synthesis uses the caller-owned cdk8s tree,
 * which must remain stable until compilation settles. Capabilities do not
 * rewrite chart bytes; later render adapters consume the profile's flags.
 */
export async function compile(
  root: ChartDefinition,
  options: CompileOptions,
): Promise<CompiledChart> {
  if (!ChartDefinition.is(root)) throw new TimonelError('INVALID_INPUT');
  checkOptions(options);
  const capabilities = options.capabilities;
  const overlay = Object.hasOwn(options, 'overlay') ? options.overlay : undefined;
  const components = Object.hasOwn(options, 'components') ? options.components : undefined;
  const files = await compileChartFiles(root, overlay, components);
  return Object.freeze({ files, capabilities });
}

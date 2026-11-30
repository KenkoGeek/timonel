import { types } from 'node:util';
import { type ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import type { ChartValues } from '../contracts/chart-values.js';
import { overlayRoot } from './overlays.js';
import {
  compileChartDefinitions,
  compileChartMetadata,
  visitNativeCharts,
  type NativeChartFile,
} from './dependencies.js';
import { importedDependencyFiles, type ImportedChartFile } from './imported-dependencies.js';
import type { Component } from '../contracts/voyage.js';
import { nativeResourceEmitter, snapshotComponents } from './native-resources.js';

/** Native text or verified opaque dependency archive. */
export type ChartFile = NativeChartFile | ImportedChartFile;

/**
 * Internal, trusted compiler stage producing already-lowered template files.
 * @remarks This is not a public raw-template authoring extension point.
 */
export type NativeTemplateEmitter = (chart: ChartDefinition) => readonly NativeChartFile[];

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function validatePath(path: unknown, library: boolean): void {
  if (typeof path !== 'string' || !path.startsWith('templates/')) invalid();
  const parts = path.split('/').slice(1);
  for (const part of parts) {
    if (
      part.length > 255 ||
      !/^[a-z0-9_][a-z0-9_.-]*$/.test(part) ||
      /[^a-z0-9_.-]/.test(part) ||
      part.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(part)
    )
      invalid();
  }
  const filename = parts.at(-1);
  if (!filename || (library && !filename.startsWith('_'))) invalid();
}

function snapshotTemplates(
  files: readonly NativeChartFile[],
  chart: ChartDefinition,
): readonly NativeChartFile[] {
  if (
    types.isProxy(files) ||
    !Array.isArray(files) ||
    Object.getPrototypeOf(files) !== Array.prototype ||
    Reflect.ownKeys(files).length !== files.length + 1
  )
    invalid();
  const result: NativeChartFile[] = [];
  const paths = new Set<string>();
  for (let index = 0; index < files.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(files, String(index));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    const value: unknown = slot.value;
    if (typeof value !== 'object' || value === null || types.isProxy(value)) invalid();
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) invalid();
    if (Reflect.ownKeys(value).length !== 2) invalid();
    const pathSlot = Object.getOwnPropertyDescriptor(value, 'path');
    const contentSlot = Object.getOwnPropertyDescriptor(value, 'content');
    if (
      !pathSlot?.enumerable ||
      !Object.hasOwn(pathSlot, 'value') ||
      !contentSlot?.enumerable ||
      !Object.hasOwn(contentSlot, 'value')
    )
      invalid();
    const path: unknown = pathSlot.value;
    const content: unknown = contentSlot.value;
    if (typeof path !== 'string' || typeof content !== 'string') invalid();
    validatePath(path, chart.kind === 'library');
    if (paths.has(path)) throw new TimonelError('CHART_FILE_COLLISION');
    paths.add(path);
    result.push(Object.freeze({ path, content }));
  }
  for (const path of paths) {
    const segments = path.split('/');
    for (let length = 1; length < segments.length; length++) {
      if (paths.has(segments.slice(0, length).join('/')))
        throw new TimonelError('CHART_FILE_COLLISION');
    }
  }
  return Object.freeze(result.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}

/**
 * Assemble native metadata, defaults and compiler-generated templates.
 * @param root - Validated root chart definition.
 * @param emit - Trusted internal lowering stage; called once per distinct definition.
 * @returns Immutable files in ascending portable-path order, without modifying their contents.
 * @remarks No cluster access, filesystem writes, external archive loading or Helm
 * evaluation. The same definition may occupy multiple physical chart locations.
 * Aliases within a parent reuse its single vendored child. Only template paths
 * are accepted from the lowering stage; metadata and dependencies are compiler-owned.
 */
export function composeNativeChart(
  root: ChartDefinition,
  emit: NativeTemplateEmitter,
): readonly NativeChartFile[] {
  if (typeof emit !== 'function') invalid();
  return assembleTemplates(root, emit, compileChartDefinitions(root));
}

function assembleTemplates(
  root: ChartDefinition,
  emit: NativeTemplateEmitter,
  metadata: readonly NativeChartFile[],
): readonly NativeChartFile[] {
  const files = Array.from(metadata);
  const cache = new Map<ChartDefinition, readonly NativeChartFile[]>();
  visitNativeCharts(root, (chart, directory) => {
    let templates = cache.get(chart);
    if (templates === undefined) {
      templates = snapshotTemplates(emit(chart), chart);
      cache.set(chart, templates);
    }
    for (const file of templates) {
      files.push(Object.freeze({ path: directory + file.path, content: file.content }));
    }
  });
  return Object.freeze(files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}

/**
 * Compile metadata, defaults and opaque dependencies as binary-aware chart files.
 * @param root - Validated native chart definition, optionally with imported dependencies.
 * @param overlay - Optional compile-time root values overlay; maps merge and arrays/scalars replace.
 * @param components - Explicit native resource associations in the root tree; no port bindings.
 * @returns Immutable sorted native templates, metadata and original external archive bytes and locks.
 * @throws TimonelError if a declared native schema or imported values contract rejects
 * the authored configuration, or if validation requires unsupported coalescing.
 * @remarks No acquisition, Helm evaluation or filesystem publication. The caller must
 * keep its resource trees stable until compilation settles. Native schemas
 * validate authored values only; runtime schema packaging and full effective
 * Helm values validation are separate.
 */
export async function compileChartFiles(
  root: ChartDefinition,
  overlay?: ChartValues,
  components?: readonly Component[],
): Promise<readonly ChartFile[]> {
  const emit = nativeResourceEmitter(root, snapshotComponents(components));
  return composeMixedChart(root, emit, overlay);
}

function sortMixed(files: ChartFile[]): readonly ChartFile[] {
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file.path)) throw new TimonelError('CHART_FILE_COLLISION');
    seen.add(file.path);
  }
  for (const file of files) {
    const parts = file.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (seen.has(parts.slice(0, i).join('/'))) throw new TimonelError('CHART_FILE_COLLISION');
    }
  }
  return Object.freeze(files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}

/** @internal Assemble native templates and verified original external archives. */
export async function composeMixedChart(
  root: ChartDefinition,
  emit: (
    chart: ChartDefinition,
  ) => readonly NativeChartFile[] | Promise<readonly NativeChartFile[]>,
  overlay?: ChartValues,
): Promise<readonly ChartFile[]> {
  if (typeof emit !== 'function') invalid();
  const values = overlayRoot(root, overlay);
  const imported = await importedDependencyFiles(root, values);
  const metadata = compileChartMetadata(root, values);
  const definitions = new Set<ChartDefinition>();
  visitNativeCharts(root, (chart) => definitions.add(chart));
  const templates = new Map<ChartDefinition, readonly NativeChartFile[]>();
  for (const chart of definitions)
    templates.set(chart, snapshotTemplates(await emit(chart), chart));
  return sortMixed([
    ...assembleTemplates(root, (chart) => templates.get(chart) ?? invalid(), metadata),
    ...imported,
  ]);
}

import { types } from 'node:util';
import { type ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import {
  compileChartDefinitions,
  visitNativeCharts,
  type NativeChartFile,
} from './dependencies.js';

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
  const files = Array.from(compileChartDefinitions(root));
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

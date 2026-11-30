import { types } from 'node:util';
import { isAlias, isMap, parseAllDocuments, visit } from 'yaml';
import { TimonelError } from './diagnostics.js';
import { readExpression, type Expression } from './expressions.js';
import { readStaticCrd, type StaticCrd } from './static-crd.js';
import { projectPathSegments } from '../compiler/filesystem.js';

/** Explicit UTF-8 data asset; its path is relative to the chart's assets directory. */
export interface ChartAsset {
  readonly path: string;
  readonly content: string;
}

/** Typed packaging options. No caller-controlled chart metadata or template paths. */
export interface ChartPackagingOptions {
  /** Ordered string expressions concatenated into Helm NOTES.txt. */
  readonly notes?: readonly Expression<string>[];
  /** Non-manifest assets, never interpreted as Go templates. */
  readonly assets?: readonly ChartAsset[];
  /** Exact declared asset paths to exclude from Helm directory loading and packaging. */
  readonly ignoreAssets?: readonly string[];
  /** Branded static CRDs, emitted only under crds/. */
  readonly crds?: readonly StaticCrd[];
}

/** Immutable admitted packaging configuration. */
export interface ChartPackaging {
  readonly notes: readonly Expression<string>[];
  readonly assets: readonly ChartAsset[];
  readonly ignoreAssets: readonly string[];
  readonly crds: readonly StaticCrd[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) invalid();
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid();
  const entries: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    entries.push([key, descriptor.value]);
  }
  return Object.fromEntries(entries);
}

function list<T>(value: unknown, transform: (entry: unknown) => T): readonly T[] {
  if (value === undefined) return Object.freeze([]);
  if (
    !Array.isArray(value) ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 10000 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    invalid();
  const result: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(value, String(index));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    result.push(transform(slot.value));
  }
  return Object.freeze(result);
}

function assetPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024) invalid();
  const parts = projectPathSegments(value);
  if (
    parts.length > 32 ||
    parts.some(
      (part) =>
        part.length > 255 ||
        !/^[a-z0-9][a-z0-9_.-]*$/.test(part) ||
        [
          'templates',
          'charts',
          'crds',
          'chart.yaml',
          'chart.lock',
          'values.yaml',
          'values.schema.json',
          'notes.txt',
          'requirements.yaml',
          'requirements.lock',
        ].includes(part) ||
        /\.(?:tgz|prov)$/.test(part),
    )
  )
    invalid();
  return value;
}

function asset(value: unknown, charge: (size: number) => void): ChartAsset {
  const data = record(value, ['path', 'content']);
  const path = assetPath(data.path);
  const content = data.content;
  if (
    typeof content !== 'string' ||
    Buffer.byteLength(content, 'utf8') > 1024 * 1024 ||
    Buffer.from(content, 'utf8').toString('utf8') !== content ||
    content.includes('\0') ||
    content.startsWith('\uFEFF')
  )
    invalid();
  charge(Buffer.byteLength(content, 'utf8'));
  // Reject recognizable Kubernetes documents, including multi-document and
  // nested envelopes. Other text remains inert in the reserved assets tree.
  try {
    let nodes = 0;
    for (const document of parseAllDocuments(content)) {
      visit(document, (_key, node, path) => {
        if (++nodes > 20_000 || path.length > 64) invalid();
        if (isMap(node) && ((node.has('apiVersion') && node.has('kind')) || node.has('<<')))
          invalid();
        // No alias expansion: alias keys and merge keys can hide envelopes.
        if (isAlias(node)) invalid();
      });
    }
  } catch {
    invalid();
  }
  return Object.freeze({ path, content });
}

/** @internal Snapshot plain, explicitly declared packaging inputs. */
export function snapshotPackaging(input: unknown, library: boolean): ChartPackaging {
  const data =
    input === undefined ? {} : record(input, ['notes', 'assets', 'ignoreAssets', 'crds']);
  const notes = list(data.notes, (value) => {
    readExpression(value as Expression<string>);
    return value as Expression<string>;
  });
  let crdBytes = 0;
  const crdNames = new Set<string>();
  const crds = list(data.crds, (value) => {
    const entry = readStaticCrd(value);
    if (crdNames.has(entry.name)) invalid();
    crdNames.add(entry.name);
    crdBytes += Buffer.byteLength(entry.content, 'utf8');
    if (crdBytes > 32 * 1024 * 1024) invalid();
    return value as StaticCrd;
  });
  if (library && (notes.length || crds.length)) invalid();
  let bytes = 0;
  const assets = [
    ...list(data.assets, (value) =>
      asset(value, (size) => {
        bytes += size;
        if (bytes > 32 * 1024 * 1024) invalid();
      }),
    ),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const paths = new Set<string>();
  for (const file of assets) {
    if (paths.has(file.path)) invalid();
    paths.add(file.path);
  }
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) if (paths.has(parts.slice(0, i).join('/'))) invalid();
  }
  const ignoreAssets = [...list(data.ignoreAssets, assetPath)].sort();
  if (
    new Set(ignoreAssets).size !== ignoreAssets.length ||
    ignoreAssets.some((path) => !paths.has(path))
  )
    invalid();
  return Object.freeze({
    notes,
    crds,
    assets: Object.freeze(assets),
    ignoreAssets: Object.freeze(ignoreAssets),
  });
}

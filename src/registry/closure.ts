import { isMap, isSeq, parseDocument } from 'yaml';
import { satisfies, validRange } from 'semver';
import { TimonelError } from '../contracts/diagnostics.js';
import { digestCanonical, sha256, type ContentDigest } from '../compiler/digest.js';
import {
  ARCHIVE_LIMITS,
  type ArchiveFile,
  type PackagedChart,
  type ReadChartArchive,
} from '../importer/archive.js';
import { exactVersion } from '../importer/source.js';
import { projectPathSegments } from '../compiler/filesystem.js';

/** Digest scheme for a vendored chart. */
export type DependencyFormat = 'archive' | 'directory';

/** One occurrence in the transitive Helm chart dependency tree. */
export type LockedDependency = Readonly<{
  /** Effective logical path, using Helm aliases where declared. */
  path: string;
  /** Physical location within the immediate parent chart. */
  location: string;
  /** Original chart metadata name. */
  name: string;
  /** Exact chart metadata version. */
  version: string;
  /** Exact archive digest or canonical directory-file digest. */
  digest: ContentDigest;
  /** Indicates which bytes or file manifest the digest covers. */
  format: DependencyFormat;
}>;

type View = Pick<ReadChartArchive, 'files' | 'packages'>;
interface Identity {
  name: string;
  version: string;
}
interface Requirement {
  name: string;
  alias: string;
  version: string;
}
interface Child extends Identity {
  location: string;
  format: DependencyFormat;
  digest: ContentDigest;
  view: View;
}

function unsupported(): never {
  throw new TimonelError('CHART_DEPENDENCY_UNSUPPORTED');
}
function ambiguous(): never {
  throw new TimonelError('CHART_DEPENDENCY_AMBIGUOUS');
}

/** @internal Portable chart identity profile shared by lock creation and parsing. */
export function lockName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 253 &&
    !/[^a-z0-9-]/.test(value) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  );
}

/** @internal Shared physical child location validation for generation and replay. */
export function validLocation(location: string, format: DependencyFormat): boolean {
  if (location.length > 255 || /[^A-Za-z0-9_.+@ /-]/.test(location)) return false;
  try {
    const parts = projectPathSegments(location);
    const leaf = parts[1];
    return (
      parts.length === 2 &&
      parts[0] === 'charts' &&
      leaf !== undefined &&
      !leaf.startsWith('_') &&
      !leaf.startsWith('.') &&
      (format === 'archive') === leaf.endsWith('.tgz')
    );
  } catch {
    return false;
  }
}

function metadata(view: View, filename: string, required: boolean) {
  const file = view.files.find((item) => item.path === filename);
  if (!file) {
    if (required) unsupported();
    return undefined;
  }
  if (file.size > ARCHIVE_LIMITS.metadataBytes) unsupported();
  try {
    const doc = parseDocument(new TextDecoder('utf-8', { fatal: true }).decode(file.read()), {
      uniqueKeys: true,
      strict: true,
      schema: 'core',
    });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) unsupported();
    return doc;
  } catch {
    return unsupported();
  }
}

function chartMetadata(view: View): Identity & { requirements: readonly Requirement[] } {
  const chart = metadata(view, 'Chart.yaml', true);
  if (!chart) unsupported();
  const name = chart.get('name');
  const version = chart.get('version');
  const apiVersion = chart.get('apiVersion');
  if (!lockName(name) || !exactVersion(version) || (apiVersion !== 'v1' && apiVersion !== 'v2'))
    unsupported();
  // The legacy Helm requirements document is accepted only for v1 and
  // without competing metadata; migration of conflicting inputs is separate.
  const legacy = metadata(view, 'requirements.yaml', false);
  if (
    legacy &&
    (apiVersion !== 'v1' ||
      chart.has('dependencies') ||
      legacy.has('name') ||
      legacy.has('version'))
  )
    unsupported();
  const declarations = (legacy ?? chart).get('dependencies', true);
  if (declarations === undefined) return { name, version, requirements: [] };
  if (!isSeq(declarations) || declarations.items.length > ARCHIVE_LIMITS.entries) unsupported();
  const seen = new Set<string>();
  const requirements: Requirement[] = [];
  for (const item of declarations.items) {
    if (!isMap(item)) unsupported();
    const childName = item.get('name');
    const selector = item.get('version');
    const alias = item.get('alias') ?? childName;
    if (
      !lockName(childName) ||
      !lockName(alias) ||
      typeof selector !== 'string' ||
      selector.length > 256 ||
      selector.trim() !== selector ||
      (!exactVersion(selector) && validRange(selector) === null)
    )
      unsupported();
    if (seen.has(alias)) ambiguous();
    seen.add(alias);
    requirements.push({ name: childName, alias, version: selector });
  }
  return { name, version, requirements };
}

function children(view: View): readonly Child[] {
  const groups = new Map<string, ArchiveFile[]>();
  const packages = new Map(view.packages.map((item) => [item.path, item]));
  for (const file of view.files) {
    if (!file.path.startsWith('charts/')) continue;
    const part = file.path.slice(7).split('/')[0];
    if (
      !part ||
      part.startsWith('_') ||
      part.startsWith('.') ||
      (file.path === 'charts/' + part && part.endsWith('.prov'))
    )
      continue;
    const location = 'charts/' + part;
    const group = groups.get(location) ?? [];
    group.push(file);
    groups.set(location, group);
  }
  const result: Child[] = [];
  for (const [location, files] of groups) {
    const format = location.endsWith('.tgz') ? 'archive' : 'directory';
    if (!validLocation(location, format)) unsupported();
    if (format === 'archive') {
      const packaged = packages.get(location);
      if (!packaged || files.length !== 1 || files[0]?.path !== location) unsupported();
      const identity = chartMetadata(packaged.chart);
      result.push({
        name: identity.name,
        version: identity.version,
        location,
        format: 'archive',
        digest: packaged.digest,
        view: packaged.chart,
      });
    } else {
      const prefix = location + '/';
      const childFiles: ArchiveFile[] = [];
      const childPackages: PackagedChart[] = [];
      for (const file of files) {
        if (file.path.startsWith(prefix))
          childFiles.push({
            path: file.path.slice(prefix.length),
            size: file.size,
            read: () => file.read(),
          });
      }
      for (const item of view.packages) {
        if (item.path.startsWith(prefix))
          childPackages.push({ ...item, path: item.path.slice(prefix.length) });
      }
      const childView: View = { files: childFiles, packages: childPackages };
      const identity = chartMetadata(childView);
      const digest = digestCanonical(
        childFiles.map((file) => ({ path: file.path, digest: sha256(file.read()) })),
      );
      result.push({
        name: identity.name,
        version: identity.version,
        location,
        format: 'directory',
        digest,
        view: childView,
      });
    }
  }
  return result;
}

/**
 * Resolve every physically admitted chart, including undeclared children and
 * disabled or aliased declared dependencies. No network, mutation or rendering.
 */
export function dependencyClosure(root: ReadChartArchive): readonly LockedDependency[] {
  const rows: LockedDependency[] = [];
  const ancestors = new Set<string>();
  // Aliases share physical chart views. Parse and hash each view only once.
  const catalog = new Map<
    View,
    { identity: ReturnType<typeof chartMetadata>; available: readonly Child[] }
  >();
  function visit(view: View, path: string, depth: number): void {
    if (depth > ARCHIVE_LIMITS.nestedDepth) throw new TimonelError('CHART_ARCHIVE_LIMIT');
    let observed = catalog.get(view);
    if (!observed) {
      observed = { identity: chartMetadata(view), available: children(view) };
      catalog.set(view, observed);
    }
    const { identity, available } = observed;
    const key = identity.name + ':' + identity.version;
    if (ancestors.has(key)) throw new TimonelError('CHART_DEPENDENCY_CYCLE');
    ancestors.add(key);
    try {
      const used = new Set<Child>();
      const effective = new Set<string>();
      function add(child: Child, alias: string) {
        if (effective.has(alias)) ambiguous();
        effective.add(alias);
        used.add(child);
        const childPath = path ? path + '/' + alias : alias;
        if (rows.length >= ARCHIVE_LIMITS.entries) throw new TimonelError('CHART_ARCHIVE_LIMIT');
        rows.push(
          Object.freeze({
            path: childPath,
            location: child.location,
            name: child.name,
            version: child.version,
            format: child.format,
            digest: child.digest,
          }),
        );
        visit(child.view, childPath, depth + 1);
      }
      for (const requirement of identity.requirements) {
        const matches = available.filter(
          (child) =>
            child.name === requirement.name &&
            (exactVersion(requirement.version)
              ? child.version === requirement.version
              : satisfies(child.version, requirement.version)),
        );
        if (matches.length === 0) throw new TimonelError('CHART_DEPENDENCY_MISSING');
        const child = matches[0];
        if (!child || matches.length !== 1) ambiguous();
        add(child, requirement.alias);
      }
      // Helm also loads undeclared vendored charts. Their contents must not
      // disappear from a supposedly complete closure.
      for (const child of available) if (!used.has(child)) add(child, child.name);
    } finally {
      ancestors.delete(key);
    }
  }
  visit(root, '', 0);
  return Object.freeze(rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}

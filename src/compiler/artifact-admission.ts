import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { CapabilityProfile } from '../contracts/capabilities.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { ARCHIVE_LIMITS, readChartArchive, type ArchiveBudget } from '../importer/archive.js';
import { readBoundedFile } from '../importer/local.js';
import {
  assertOfflineArchiveSchemas,
  assertOfflineSchema,
} from '../integrations/helm/offline-schema.js';
import { ChartLock } from '../registry/lock.js';
import type {
  ArtifactFileDigest,
  ArtifactLockDigest,
  ArtifactToolVersions,
  BuildArtifactManifest,
} from './artifact.js';
import { resolveRegistry } from './artifact-registry.js';
import {
  canonicalJson,
  digestCanonical,
  isContentDigest,
  sha256,
  type ContentDigest,
} from './digest.js';
import { projectPathSegments } from './filesystem.js';

const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 20_000;

function mismatch(): never {
  throw new TimonelError('ARTIFACT_REGISTRY_MISMATCH');
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) mismatch();
  return Object.fromEntries(Object.entries(value));
}

function digest(value: unknown): ContentDigest {
  if (!isContentDigest(value)) mismatch();
  return value;
}

function path(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) mismatch();
  const parts = projectPathSegments(value);
  if (
    parts.length > 128 ||
    parts.some((part) => part.length > 255 || !/^[A-Za-z0-9_.+@ -]+$/.test(part))
  )
    mismatch();
  return value;
}

function string(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) mismatch();
  return value;
}

function fileEvidence(value: unknown): ArtifactFileDigest {
  const item = record(value);
  if (
    typeof item.size !== 'number' ||
    !Number.isSafeInteger(item.size) ||
    item.size < 0 ||
    item.size > ARCHIVE_LIMITS.fileBytes
  )
    mismatch();
  return Object.freeze({ path: path(item.path), digest: digest(item.digest), size: item.size });
}

function lockEvidence(value: unknown): ArtifactLockDigest {
  const item = record(value);
  return Object.freeze({
    path: path(item.path),
    digest: digest(item.digest),
    schemaProvenanceDigest: digest(item.schemaProvenanceDigest),
    ...(item.manifestDigest === undefined ? {} : { manifestDigest: digest(item.manifestDigest) }),
  });
}

function sortedPaths(items: readonly { path: string }[]): void {
  let previous = '';
  for (const item of items) {
    if (item.path <= previous) mismatch();
    previous = item.path;
  }
}

function parseManifest(
  bytes: Buffer,
  expected: ContentDigest,
): { manifest: BuildArtifactManifest; capabilities: CapabilityProfile } {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const raw: unknown = JSON.parse(text);
  const data = record(raw);
  if (
    data.schemaVersion !== 1 ||
    data.chartPath !== 'chart' ||
    data.digest !== expected ||
    !Array.isArray(data.files) ||
    !Array.isArray(data.locks) ||
    data.files.length > MAX_FILES ||
    data.locks.length > MAX_FILES
  )
    mismatch();
  const files = Object.freeze(data.files.map(fileEvidence));
  const locks = Object.freeze(data.locks.map(lockEvidence));
  sortedPaths(files);
  sortedPaths(locks);
  const profile = record(data.capabilities);
  if (typeof profile.kubeVersion !== 'string' || !Array.isArray(profile.apiVersions)) mismatch();
  const apiVersions: string[] = [];
  for (const version of profile.apiVersions) {
    if (typeof version !== 'string') mismatch();
    apiVersions.push(version);
  }
  const capabilities = new CapabilityProfile({ kubeVersion: profile.kubeVersion, apiVersions });
  if (capabilities.fingerprint !== data.capabilityFingerprint)
    throw new TimonelError('ARTIFACT_FINGERPRINT_MISMATCH');
  const versions = record(data.toolVersions);
  const toolVersions: ArtifactToolVersions = Object.freeze({
    compiler: string(versions.compiler),
    node: string(versions.node),
    helm: string(versions.helm),
    helmCommit: string(versions.helmCommit),
    typescriptDeclared: string(versions.typescriptDeclared),
  });
  if (
    toolVersions.helm !== capabilities.helmVersion ||
    toolVersions.helmCommit !== capabilities.helmCommit
  )
    mismatch();
  const payload = {
    schemaVersion: 1 as const,
    chartPath: 'chart' as const,
    chartDigest: digestCanonical(files),
    lockDigest: digestCanonical(locks.map(({ path, digest }) => ({ path, digest }))),
    files,
    locks,
    toolVersions,
    capabilityFingerprint: capabilities.fingerprint,
    capabilities: Object.freeze({
      kubeVersion: capabilities.kubeVersion,
      apiVersions: capabilities.apiVersions,
    }),
  };
  if (digestCanonical(payload) !== expected) mismatch();
  const manifest: BuildArtifactManifest = Object.freeze({ ...payload, digest: expected });
  if (canonicalJson(manifest) !== text) mismatch();
  return { manifest, capabilities };
}

type Expected = Readonly<{ digest: ContentDigest; size?: number; chart?: boolean }>;

function inventory(manifest: BuildArtifactManifest, manifestBytes: Buffer) {
  const files = new Map<string, Expected>();
  const dirs = new Set<string>();
  const folded = new Map<string, string>();
  function directory(name: string): void {
    if (name === '.') return;
    if (files.has(name)) mismatch();
    const prior = folded.get(name.toLowerCase());
    if (prior !== undefined && prior !== name) mismatch();
    folded.set(name.toLowerCase(), name);
    dirs.add(name);
    directory(dirname(name));
  }
  function add(name: string, entry: Expected): void {
    if (dirs.has(name)) mismatch();
    const prior = folded.get(name.toLowerCase());
    if (prior !== undefined && prior !== name) mismatch();
    folded.set(name.toLowerCase(), name);
    const old = files.get(name);
    if (old !== undefined && (old.digest !== entry.digest || old.size !== entry.size)) mismatch();
    files.set(name, entry);
    directory(dirname(name));
  }
  add('manifest.json', { digest: sha256(manifestBytes), size: manifestBytes.length });
  const archived = new Set(manifest.locks.map((lock) => lock.path));
  for (const file of manifest.files) {
    const name = 'chart/' + file.path;
    if (file.path.endsWith('.tgz') !== archived.has(file.path)) mismatch();
    add(name, { digest: file.digest, size: file.size, chart: true });
    if (basename(file.path) === 'Chart.yaml') directory(dirname(name) + '/templates');
  }
  if (!files.has('chart/Chart.yaml') || !files.has('chart/values.yaml')) mismatch();
  for (const lock of manifest.locks) {
    if (!files.has('chart/' + lock.path) || !lock.path.endsWith('.tgz')) mismatch();
    add('evidence/locks/' + lock.digest.slice(7) + '.json', { digest: lock.digest });
    add('evidence/schemas/' + lock.schemaProvenanceDigest.slice(7) + '.json', {
      digest: lock.schemaProvenanceDigest,
    });
    if (lock.manifestDigest !== undefined)
      add('evidence/oci/' + lock.manifestDigest.slice(7) + '.json', {
        digest: lock.manifestDigest,
      });
  }
  return { files, dirs };
}

/** @internal Verify a registered artifact into a private chart snapshot. */
export async function admitArtifact(
  project: string,
  artifact: string,
  expected: ContentDigest,
  staging: string,
) {
  try {
    if (!isContentDigest(expected) || basename(artifact) !== expected.slice(7)) mismatch();
    const root = await resolveRegistry(project, artifact);
    const manifestBytes = await readBoundedFile(join(root, 'manifest.json'), MAX_MANIFEST_BYTES);
    const admitted = parseManifest(manifestBytes, expected);
    const { files, dirs } = inventory(admitted.manifest, manifestBytes);
    const seenFiles = new Map<string, Buffer>();
    let total = 0;
    const budget: ArchiveBudget = { entries: 0, expandedBytes: ARCHIVE_LIMITS.expandedBytes };
    async function walk(from: string, relative: string): Promise<void> {
      const stat = await lstat(from);
      if (!stat.isDirectory() || stat.isSymbolicLink()) mismatch();
      if (relative === 'chart' || relative.startsWith('chart/'))
        await mkdir(join(staging, relative), { mode: 0o700 });
      for (const name of await readdir(from)) {
        const key = relative ? relative + '/' + name : name;
        const child = join(from, name);
        const entry = files.get(key);
        if (entry !== undefined) {
          const bytes = await readBoundedFile(child, entry.size ?? MAX_MANIFEST_BYTES);
          total += bytes.length;
          if (total > MAX_TOTAL_BYTES || (entry.size !== undefined && bytes.length !== entry.size))
            mismatch();
          if (key.startsWith('evidence/locks/')) {
            if (
              ChartLock.parse(
                new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
              ).digest !== entry.digest
            )
              mismatch();
          } else if (sha256(bytes) !== entry.digest) mismatch();
          if (entry.chart === true) {
            if (key.endsWith('.tgz')) {
              assertOfflineArchiveSchemas(await readChartArchive(bytes, entry.digest, budget));
            } else if (basename(key) === 'values.schema.json') {
              assertOfflineSchema(bytes);
            }
            await writeFile(join(staging, key), bytes, { mode: 0o600, flag: 'wx' });
          }
          seenFiles.set(key, bytes);
          files.delete(key);
        } else if (dirs.delete(key)) await walk(child, key);
        else mismatch();
      }
    }
    await walk(root, '');
    if (files.size || dirs.size) mismatch();
    for (const entry of admitted.manifest.locks) {
      const lockBytes = seenFiles.get('evidence/locks/' + entry.digest.slice(7) + '.json');
      const archive = seenFiles.get('chart/' + entry.path);
      if (!lockBytes || !archive) mismatch();
      const lock = ChartLock.parse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(lockBytes),
      );
      const manifest =
        entry.manifestDigest === undefined
          ? undefined
          : seenFiles.get('evidence/oci/' + entry.manifestDigest.slice(7) + '.json');
      if (
        lock.source.digest !== sha256(archive) ||
        lock.source.manifestDigest !== entry.manifestDigest
      )
        mismatch();
      await lock.verify(archive, manifest);
    }
    return admitted;
  } catch (error) {
    if (
      error instanceof TimonelError &&
      ['ARTIFACT_FINGERPRINT_MISMATCH', 'INSPECT_SCHEMA_EXTERNAL_REFERENCE'].includes(
        error.diagnostic.code,
      )
    )
      throw error;
    throw new TimonelError('ARTIFACT_REGISTRY_MISMATCH');
  }
}

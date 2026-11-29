import { isMap, isSeq, isScalar, parseDocument } from 'yaml';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import {
  isContentDigest,
  sha256,
  verifyDigest,
  type ContentDigest,
} from '../../compiler/digest.js';
import { ARCHIVE_LIMITS } from '../../importer/archive.js';
import {
  ResolvedChartSource,
  exactVersion,
  type ChartCandidate,
  type RepositoryChartSource,
  type OciChartSource,
} from '../../importer/source.js';
import { type ChartTransport } from './transport.js';

const INDEX_LIMIT = 4 * 1024 * 1024;
export const MANIFEST_LIMIT = 256 * 1024;
const OCI_MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const OCI_CONFIG = 'application/vnd.cncf.helm.config.v1+json';
const OCI_LAYER = 'application/vnd.cncf.helm.chart.content.v1.tar+gzip';
const OCI_PROVENANCE = 'application/vnd.cncf.helm.chart.provenance.v1.prov';

function failed(): never {
  throw new TimonelError('CHART_ACQUISITION_FAILED');
}
function mismatch(): never {
  throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return failed();
  }
}

function document(text: string) {
  try {
    const doc = parseDocument(text, { uniqueKeys: true, strict: true, schema: 'core' });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) failed();
    return doc;
  } catch {
    return failed();
  }
}

/** Verify that Helm itself reads the same exact chart metadata from admitted bytes. */
export function assertHelmIdentity(text: string, source: ResolvedChartSource): void {
  const doc = document(text);
  if (doc.get('name') !== source.name || doc.get('version') !== source.version) failed();
}

interface RepositoryEntry {
  readonly candidate: ChartCandidate;
  readonly url: string;
}

/** Read an origin-scoped repository catalog without expanding YAML aliases. */
export async function repositoryEntries(
  transport: ChartTransport,
  source: RepositoryChartSource,
): Promise<readonly RepositoryEntry[]> {
  const base = new URL(source.repository + '/');
  const index = await transport.get(
    new URL('index.yaml', base).href,
    INDEX_LIMIT,
    'application/yaml, text/yaml, */*',
  );
  const doc = document(decode(index));
  if (doc.get('apiVersion') !== 'v1') failed();
  const entries = doc.get('entries', true);
  if (!isMap(entries)) failed();
  const versions = entries.get(source.name, true);
  if (versions === undefined) throw new TimonelError('CHART_SOURCE_NOT_FOUND');
  if (!isSeq(versions) || versions.items.length > 10_000) failed();
  const result: RepositoryEntry[] = [];
  for (const entry of versions.items) {
    if (!isMap(entry)) failed();
    const version = entry.get('version');
    if (!exactVersion(version) || entry.get('name') !== source.name) failed();
    const digest = entry.get('digest');
    if (typeof digest !== 'string') failed();
    const pin = digest.startsWith('sha256:') ? digest : 'sha256:' + digest;
    if (!isContentDigest(pin)) failed();
    const urls = entry.get('urls', true);
    if (!isSeq(urls) || urls.items.length < 1 || urls.items.length > 32) failed();
    const first = urls.items[0];
    if (!isScalar(first) || typeof first.value !== 'string' || first.value.length > 2048) failed();
    let url: URL;
    try {
      url = new URL(first.value, base);
    } catch {
      return failed();
    }
    if (url.origin !== base.origin || url.username || url.password || url.hash || url.search)
      failed();
    result.push({ candidate: { name: source.name, version, digest: pin }, url: url.href });
  }
  return result;
}

/** Recheck the live origin index before downloading the exact pinned archive. */
export async function fetchPinnedRepository(
  transport: ChartTransport,
  source: ResolvedChartSource,
): Promise<Buffer> {
  if (source.source.kind !== 'repository') failed();
  const entries = await repositoryEntries(transport, source.source);
  const matches = entries.filter((entry) => entry.candidate.version === source.version);
  if (matches.length === 0) throw new TimonelError('CHART_SOURCE_NOT_FOUND');
  let selected: string | undefined;
  for (const entry of matches) {
    if (entry.candidate.digest !== source.digest) mismatch();
    if (selected !== undefined && selected !== entry.url) failed();
    selected = entry.url;
  }
  if (selected === undefined) failed();
  const archive = await transport.get(
    selected,
    ARCHIVE_LIMITS.compressedBytes,
    'application/gzip, application/octet-stream',
  );
  if (!verifyDigest(archive, source.digest)) mismatch();
  return archive;
}

interface Descriptor {
  digest: ContentDigest;
  size: number;
}
function descriptor(value: unknown, media: string): Descriptor {
  if (
    !object(value) ||
    value.mediaType !== media ||
    !isContentDigest(value.digest) ||
    typeof value.size !== 'number' ||
    !Number.isSafeInteger(value.size) ||
    value.size < 1 ||
    value.urls !== undefined ||
    value.data !== undefined
  )
    failed();
  return { digest: value.digest, size: value.size };
}
function json(bytes: Uint8Array): unknown {
  try {
    // Check duplicate keys before converting JSON. No alias expansion.
    const text = decode(bytes);
    const parsed: unknown = JSON.parse(text);
    document(text);
    return parsed;
  } catch {
    return failed();
  }
}
function inspectManifest(manifest: Uint8Array): { config: Descriptor; layer: Descriptor } {
  if (
    types.isProxy(manifest) ||
    !types.isUint8Array(manifest) ||
    manifest.byteLength > MANIFEST_LIMIT
  )
    failed();
  const value = json(manifest);
  if (
    !object(value) ||
    value.schemaVersion !== 2 ||
    value.mediaType !== OCI_MANIFEST ||
    !Array.isArray(value.layers) ||
    value.layers.length < 1 ||
    value.layers.length > 2
  )
    failed();
  const config = descriptor(value.config, OCI_CONFIG);
  if (config.size > MANIFEST_LIMIT) failed();
  let layer: Descriptor | undefined;
  let provenance = false;
  for (const item of value.layers) {
    if (!object(item)) failed();
    if (item.mediaType === OCI_LAYER && !layer) layer = descriptor(item, OCI_LAYER);
    else if (item.mediaType === OCI_PROVENANCE && !provenance) {
      if (descriptor(item, OCI_PROVENANCE).size > MANIFEST_LIMIT) failed();
      provenance = true;
    } else failed();
  }
  if (!layer || layer.size > ARCHIVE_LIMITS.compressedBytes) failed();
  return { config, layer };
}

function manifestDescriptors(
  source: ResolvedChartSource,
  manifest: Uint8Array,
): { config: Descriptor; layer: Descriptor } {
  if (
    !ResolvedChartSource.is(source) ||
    source.source.kind !== 'oci' ||
    source.manifestDigest === undefined ||
    types.isProxy(manifest) ||
    !types.isUint8Array(manifest) ||
    manifest.byteLength > MANIFEST_LIMIT
  )
    failed();
  if (!verifyDigest(manifest, source.manifestDigest)) mismatch();
  const descriptors = inspectManifest(manifest);
  if (descriptors.layer.digest !== source.digest) failed();
  return descriptors;
}

/** OCI Distribution API base for the exact repository. */
export function ociBase(source: OciChartSource): string {
  const reference = new URL(source.reference.replace(/^oci:/, 'https:'));
  return reference.origin + '/v2' + reference.pathname;
}

/** Read a complete, bounded tag list. Reject pagination rather than silently omit tags. */
export async function ociTags(
  transport: ChartTransport,
  source: OciChartSource,
): Promise<readonly string[]> {
  const bytes = await transport.get(
    ociBase(source) + '/tags/list',
    MANIFEST_LIMIT,
    'application/json',
    true,
  );
  const result = json(bytes);
  const expectedName = new URL(source.reference.replace(/^oci:/, 'https:')).pathname.slice(1);
  if (
    !object(result) ||
    result.name !== expectedName ||
    !Array.isArray(result.tags) ||
    result.tags.length > 10_000
  )
    failed();
  const tags = new Set<string>();
  for (const value of result.tags) {
    if (
      typeof value !== 'string' ||
      value.length > 128 ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value)
    )
      failed();
    tags.add(value);
  }
  return [...tags].sort();
}

/** Read a manifest and its content-addressed config to establish a chart candidate. */
export async function ociCandidate(
  transport: ChartTransport,
  source: OciChartSource,
  reference: string,
  expectedVersion?: string,
): Promise<ChartCandidate> {
  const base = ociBase(source);
  const manifest = await transport.get(
    base + '/manifests/' + reference,
    MANIFEST_LIMIT,
    OCI_MANIFEST,
  );
  const manifestDigest = sha256(manifest);
  if (isContentDigest(reference) && reference !== manifestDigest) mismatch();
  const { config, layer } = inspectManifest(manifest);
  const configBytes = await transport.get(
    base + '/blobs/' + config.digest,
    config.size,
    OCI_CONFIG,
  );
  if (configBytes.length !== config.size || !verifyDigest(configBytes, config.digest)) mismatch();
  const metadata = json(configBytes);
  const name = source.reference.split('/').at(-1);
  if (
    !object(metadata) ||
    typeof name !== 'string' ||
    metadata.name !== name ||
    !exactVersion(metadata.version) ||
    (expectedVersion !== undefined && metadata.version !== expectedVersion)
  )
    failed();
  return Object.freeze({ name, version: metadata.version, digest: layer.digest, manifestDigest });
}

/** Bind a pinned OCI manifest to the chart layer and return its exact size. */
export function verifyOciManifest(source: ResolvedChartSource, manifest: Uint8Array): number {
  return manifestDescriptors(source, manifest).layer.size;
}

/** Fetch an OCI chart by manifest digest, validating the origin and all required descriptors. */
export async function fetchPinnedOci(
  transport: ChartTransport,
  source: ResolvedChartSource,
): Promise<{ archive: Buffer; manifest: Buffer }> {
  if (source.source.kind !== 'oci' || source.manifestDigest === undefined) failed();
  const base = ociBase(source.source);
  const manifest = await transport.get(
    base + '/manifests/' + source.manifestDigest,
    MANIFEST_LIMIT,
    OCI_MANIFEST,
  );
  const { config, layer } = manifestDescriptors(source, manifest);
  const configBytes = await transport.get(
    base + '/blobs/' + config.digest,
    config.size,
    OCI_CONFIG,
  );
  if (configBytes.length !== config.size || !verifyDigest(configBytes, config.digest)) mismatch();
  const metadata = json(configBytes);
  if (!object(metadata) || metadata.name !== source.name || metadata.version !== source.version)
    failed();
  const archive = await transport.get(base + '/blobs/' + layer.digest, layer.size, OCI_LAYER);
  if (archive.length !== layer.size || !verifyDigest(archive, layer.digest)) mismatch();
  return { archive, manifest };
}

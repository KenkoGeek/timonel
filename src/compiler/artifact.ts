import { readFile } from 'node:fs/promises';
import { parse } from 'semver';
import type { ChartDefinition } from '../contracts/chart.js';
import { TimonelError } from '../contracts/diagnostics.js';
import type { SchemaProvenance } from '../type-system/schema-model.js';
import { compile, type CompileOptions, type CompiledChart } from './index.js';
import { canonicalJson, digestCanonical, sha256, type ContentDigest } from './digest.js';

/** Exact content evidence for a file relative to the compiled chart directory. */
export type ArtifactFileDigest = Readonly<{
  /** Portable slash-delimited chart-relative path. */
  path: string;
  /** SHA-256 of UTF-8 text or original opaque archive bytes. */
  digest: ContentDigest;
  /** Number of bytes hashed, not JavaScript string length. */
  size: number;
}>;

/** Pinned external dependency evidence at a physical chart placement. */
export type ArtifactLockDigest = Readonly<{
  /** Chart-relative path of the original vendored archive. */
  path: string;
  /** Digest of the verified canonical ChartLock payload. */
  digest: ContentDigest;
  /** Digest of the original OCI manifest, when applicable. */
  manifestDigest?: ContentDigest;
  /** Canonical digest of imported schema and supplemental-contract provenance. */
  schemaProvenanceDigest: ContentDigest;
}>;

/** Tool identities used or declared by this in-memory compiler stage. */
export type ArtifactToolVersions = Readonly<{
  /** Version of the installed Timonel package. */
  compiler: string;
  /** Node.js runtime executing the compiler. */
  node: string;
  /** Certified Helm release expected for subsequent rendering. */
  helm: string;
  /** Certified Helm source revision; not a live binary observation. */
  helmCommit: string;
  /** TypeScript build dependency declared by the installed package, not the caller's compiler. */
  typescriptDeclared: string;
}>;

/** Canonical, versioned content and provenance manifest for an in-memory build. */
export type BuildArtifactManifest = Readonly<{
  /** Manifest format version. */
  schemaVersion: 1;
  /** SHA-256 of canonical manifest data excluding this field. */
  digest: ContentDigest;
  /** Intended directory relative to a future artifact publication root. */
  chartPath: 'chart';
  /** Canonical digest of sorted chart-relative file evidence, not a Helm package digest. */
  chartDigest: ContentDigest;
  /** Canonical digest of sorted archive path/ChartLock digest pairs, including empty lists. */
  lockDigest: ContentDigest;
  /** Evidence for every compiled chart file, in portable path order. */
  files: readonly ArtifactFileDigest[];
  /** Verified imported lock evidence per physical archive placement. */
  locks: readonly ArtifactLockDigest[];
  /** Compiler, runtime and declared tool versions. */
  toolVersions: ArtifactToolVersions;
  /** Fingerprint of the explicit Helm client-side capability profile. */
  capabilityFingerprint: ContentDigest;
  /** Declared Kubernetes version and additional API entries. */
  capabilities: Readonly<{ kubeVersion: string; apiVersions: readonly string[] }>;
}>;

/** In-memory compilation with a deterministic provenance manifest. */
export interface BuildArtifact extends CompiledChart {
  /** Immutable, versioned content evidence. */
  readonly manifest: BuildArtifactManifest;
  /** Exact canonical JSON bytes as UTF-8 text, without a trailing newline. */
  readonly manifestJson: string;
}

function exactVersion(value: unknown): string {
  if (typeof value !== 'string') throw new TimonelError('OPERATION_FAILED');
  const parsed = parse(value);
  if (
    parsed === null ||
    value !== parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '')
  )
    throw new TimonelError('OPERATION_FAILED');
  return value;
}

async function toolVersions(compiled: CompiledChart): Promise<ArtifactToolVersions> {
  try {
    const metadata: unknown = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    if (
      typeof metadata !== 'object' ||
      metadata === null ||
      !('name' in metadata) ||
      metadata.name !== 'timonel' ||
      !('version' in metadata) ||
      !('devDependencies' in metadata)
    )
      throw new TimonelError('OPERATION_FAILED');
    const dev = metadata.devDependencies;
    if (typeof dev !== 'object' || dev === null || !('typescript' in dev))
      throw new TimonelError('OPERATION_FAILED');
    return Object.freeze({
      compiler: exactVersion(metadata.version),
      node: exactVersion(process.versions.node),
      helm: compiled.capabilities.helmVersion,
      helmCommit: compiled.capabilities.helmCommit,
      typescriptDeclared: exactVersion(dev.typescript),
    });
  } catch (error) {
    if (error instanceof TimonelError) throw error;
    throw new TimonelError('OPERATION_FAILED', { cause: error });
  }
}

/** @internal Canonical imported schema evidence shared with the artifact registry. */
export function schemaEvidence(schema: SchemaProvenance): string {
  return canonicalJson({
    kind: schema.kind,
    ...(schema.digest === undefined ? {} : { digest: schema.digest }),
    ...(schema.supplemental === undefined
      ? {}
      : { supplemental: schema.supplemental.map(({ pointer, digest }) => ({ pointer, digest })) }),
  });
}

function evidence(compiled: CompiledChart) {
  const files: ArtifactFileDigest[] = [];
  const locks: ArtifactLockDigest[] = [];
  for (const file of compiled.files) {
    if ('read' in file) {
      const bytes = file.read();
      const digest = sha256(bytes);
      if (digest !== file.digest || digest !== file.lock.source.digest)
        throw new TimonelError('CHART_SOURCE_DIGEST_MISMATCH');
      files.push(Object.freeze({ path: file.path, digest, size: bytes.byteLength }));
      const manifestDigest = file.lock.source.manifestDigest;
      const schemaProvenanceDigest = sha256(schemaEvidence(file.schema));
      locks.push(
        Object.freeze({
          path: file.path,
          digest: file.lock.digest,
          ...(manifestDigest === undefined ? {} : { manifestDigest }),
          schemaProvenanceDigest,
        }),
      );
    } else {
      files.push(
        Object.freeze({
          path: file.path,
          digest: sha256(file.content),
          size: Buffer.byteLength(file.content, 'utf8'),
        }),
      );
    }
  }
  return { files: Object.freeze(files), locks: Object.freeze(locks) };
}

/**
 * Build a deterministic manifest from the trusted chart-file compiler.
 * @param root - Validated native root and optional verified imported dependencies.
 * @param options - Explicit capability profile and optional environment overlay.
 * @returns Immutable chart files, declared profile and canonical manifest.
 * @throws TimonelError for invalid compilation inputs, inconsistent archive
 * evidence or unavailable installed compiler metadata.
 * @remarks Does not accept caller-authored artifact files, contact a cluster,
 * publish files or package a tgz. An explicit helmExecutable enables
 * effective schema validation in a private temporary directory.
 * Explicit native components are
 * synthesized using their caller-owned cdk8s trees.
 * Tool identities and declared capability assumptions are not a live environment
 * attestation. The artifact digest is integrity evidence, not a signature.
 * Publication and offline artifact admission are separate compiler stages.
 */
export async function buildArtifact(
  root: ChartDefinition,
  options: CompileOptions,
): Promise<BuildArtifact> {
  const compiled = await compile(root, options);
  const { files, locks } = evidence(compiled);
  const payload = Object.freeze({
    schemaVersion: 1 as const,
    chartPath: 'chart' as const,
    chartDigest: digestCanonical(files),
    lockDigest: digestCanonical(locks.map(({ path, digest }) => ({ path, digest }))),
    files,
    locks,
    toolVersions: await toolVersions(compiled),
    capabilityFingerprint: compiled.capabilities.fingerprint,
    capabilities: Object.freeze({
      kubeVersion: compiled.capabilities.kubeVersion,
      apiVersions: compiled.capabilities.apiVersions,
    }),
  });
  const manifest: BuildArtifactManifest = Object.freeze({
    ...payload,
    digest: digestCanonical(payload),
  });
  return Object.freeze({ ...compiled, manifest, manifestJson: canonicalJson(manifest) });
}

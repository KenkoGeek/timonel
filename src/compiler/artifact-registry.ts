import { lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { BigIntStats } from 'node:fs';
import { TimonelError } from '../contracts/diagnostics.js';
import { readBoundedFile, resolveLocalSource } from '../importer/local.js';
import { ChartLock } from '../registry/lock.js';
import { projectPathSegments, writeAtomicFile } from './filesystem.js';
import { sha256, type ContentDigest } from './digest.js';
import { schemaEvidence, type BuildArtifact } from './artifact.js';

type Content = string | Uint8Array;
type Layout = Readonly<{
  files: ReadonlyMap<string, Content>;
  directories: ReadonlySet<string>;
}>;

function blocked(): never {
  throw new TimonelError('ARTIFACT_REGISTRY_MISMATCH');
}

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function statIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

function sameDirectory(current: BigIntStats | undefined, expected: BigIntStats): boolean {
  return (
    current !== undefined &&
    current.isDirectory() &&
    !current.isSymbolicLink() &&
    current.dev === expected.dev &&
    current.ino === expected.ino
  );
}

/** @internal Resolve an existing registry directory strictly within the project. */
export async function resolveRegistry(project: string, directory: string): Promise<string> {
  if (typeof project !== 'string' || !isAbsolute(project) || resolve(project) !== project)
    throw new TimonelError('INVALID_INPUT');
  projectPathSegments(directory);
  try {
    const target = await resolveLocalSource(project, directory);
    if (!(await lstat(target)).isDirectory()) throw new TimonelError('INVALID_INPUT');
    return target;
  } catch (error) {
    if (error instanceof TimonelError) throw error;
    throw new TimonelError('INVALID_INPUT', { cause: error });
  }
}

function layout(artifact: BuildArtifact): Layout {
  const files = new Map<string, Content>();
  const directories = new Set<string>(['chart']);
  function directory(path: string): void {
    if (path === '.') return;
    projectPathSegments(path);
    if (files.has(path)) blocked();
    directories.add(path);
    directory(dirname(path));
  }
  function add(path: string, content: Content): void {
    projectPathSegments(path);
    if (directories.has(path)) blocked();
    const prior = files.get(path);
    if (prior !== undefined && sha256(prior) !== sha256(content)) blocked();
    directory(dirname(path));
    files.set(path, content);
  }

  add('manifest.json', artifact.manifestJson);
  const evidence = new Map(artifact.manifest.files.map((entry) => [entry.path, entry]));
  const locks = new Map(artifact.manifest.locks.map((entry) => [entry.path, entry]));
  for (const file of artifact.files) {
    const bytes = 'read' in file ? file.read() : file.content;
    const expected = evidence.get(file.path);
    if (
      !expected ||
      sha256(bytes) !== expected.digest ||
      (typeof bytes === 'string' ? Buffer.byteLength(bytes, 'utf8') : bytes.byteLength) !==
        expected.size
    )
      blocked();
    const path = 'chart/' + file.path;
    add(path, bytes);
    evidence.delete(file.path);
    if ('content' in file && file.path.split('/').at(-1) === 'Chart.yaml')
      directory(dirname(path) + '/templates');
    if ('read' in file) {
      const entry = locks.get(file.path);
      const lock = file.lock.serialize();
      const schema = schemaEvidence(file.schema);
      if (
        !entry ||
        ChartLock.parse(lock).digest !== entry.digest ||
        sha256(schema) !== entry.schemaProvenanceDigest
      )
        blocked();
      add('evidence/locks/' + entry.digest.slice(7) + '.json', lock);
      add('evidence/schemas/' + entry.schemaProvenanceDigest.slice(7) + '.json', schema);
      const manifest = file.readManifest();
      if (manifest !== undefined) {
        const digest = sha256(manifest);
        if (digest !== entry.manifestDigest) blocked();
        add('evidence/oci/' + digest.slice(7) + '.json', manifest);
      } else if (entry.manifestDigest !== undefined) blocked();
      locks.delete(file.path);
    }
  }
  if (evidence.size || locks.size) blocked();
  return { files, directories };
}

async function verifyTree(root: string, expected: Layout): Promise<void> {
  const remaining = new Set(expected.files.keys());
  const dirs = new Set(expected.directories);
  async function visit(path: string, relative: string): Promise<void> {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) blocked();
    for (const name of await readdir(path)) {
      const key = relative ? relative + '/' + name : name;
      const child = join(path, name);
      const data = expected.files.get(key);
      if (data !== undefined) {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        const observed = await readBoundedFile(child, bytes.byteLength);
        if (!observed.equals(bytes)) blocked();
        remaining.delete(key);
      } else if (dirs.delete(key)) {
        await visit(child, key);
      } else blocked();
    }
  }
  try {
    await visit(root, '');
    if (remaining.size || dirs.size) blocked();
  } catch (error) {
    throw new TimonelError('ARTIFACT_REGISTRY_MISMATCH', { cause: error });
  }
}

/**
 * @internal Publish an internally built artifact through a private same-directory
 * staging tree and a single rename. A cooperating writer reserves the digest
 * before staging. Existing artifacts are compared byte-for-byte, never repaired.
 */
export async function registerArtifact(
  registry: string,
  artifact: BuildArtifact,
): Promise<{ readonly digest: ContentDigest; readonly reused: boolean }> {
  const expected = layout(artifact);
  const digest = artifact.manifest.digest;
  const key = digest.slice(7);
  const destination = join(registry, key);
  const reservation = join(registry, '.rig-' + key + '.lock');
  const rootIdentity = await lstat(registry, { bigint: true });
  if (!rootIdentity.isDirectory() || rootIdentity.isSymbolicLink()) blocked();
  const verifyRoot = async () => {
    if (!sameDirectory(await statIfPresent(registry), rootIdentity)) blocked();
  };
  if (await statIfPresent(destination)) {
    await verifyTree(destination, expected);
    await verifyRoot();
    return Object.freeze({ digest, reused: true });
  }

  try {
    await mkdir(reservation, { mode: 0o700 });
  } catch (error) {
    throw new TimonelError('BLOCKING_FINDING', { cause: error });
  }

  let stage: string | undefined;
  let stageIdentity: BigIntStats | undefined;
  let reservedIdentity: BigIntStats | undefined;
  let reused = false;
  let failure: unknown;
  try {
    reservedIdentity = await lstat(reservation, { bigint: true });
    await verifyRoot();
    if (await statIfPresent(destination)) {
      await verifyTree(destination, expected);
      reused = true;
    } else {
      stage = await mkdtemp(join(registry, '.rig-stage-'));
      stageIdentity = await lstat(stage, { bigint: true });
      for (const dir of [...expected.directories].sort()) {
        await mkdir(join(stage, dir), { mode: 0o700 });
      }
      for (const [path, bytes] of expected.files) await writeAtomicFile(stage, path, bytes);
      await verifyTree(stage, expected);
      await verifyRoot();
      if (
        !sameDirectory(await statIfPresent(stage), stageIdentity) ||
        !sameDirectory(await statIfPresent(reservation), reservedIdentity) ||
        (await statIfPresent(destination))
      )
        blocked();
      await rename(stage, destination);
      stage = undefined;
    }
  } catch (error) {
    failure = error;
  }
  try {
    await verifyRoot();
    if (stage !== undefined) {
      if (!stageIdentity || !sameDirectory(await statIfPresent(stage), stageIdentity)) blocked();
      await rm(stage, { recursive: true, force: false });
    }
    if (!reservedIdentity || !sameDirectory(await statIfPresent(reservation), reservedIdentity))
      blocked();
    await rmdir(reservation);
  } catch (error) {
    throw new TimonelError('INCOMPLETE_EVIDENCE', {
      cause: new AggregateError(failure === undefined ? [error] : [failure, error]),
    });
  }
  if (failure !== undefined) {
    if (failure instanceof TimonelError) throw failure;
    throw new TimonelError('OPERATION_FAILED', { cause: failure });
  }
  return Object.freeze({ digest, reused });
}

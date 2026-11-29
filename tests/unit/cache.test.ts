import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  CachedChart,
  ChartCache,
  ChartLock,
  ResolvedChartSource,
  TimonelError,
  type DiagnosticCode,
} from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'timonel-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = await chartArchive([{ name: 'worker/values.yaml', content: 'enabled: true\n' }]);
  const digest = sha256(bytes);
  const local = ResolvedChartSource.resolve({ kind: 'local', path: 'charts/worker.tgz' }, [
    { name: 'worker', version: '1.2.3', digest },
  ]);
  const repository = ResolvedChartSource.resolve(
    {
      kind: 'repository',
      repository: 'https://charts.example.invalid',
      name: 'worker',
      version: '1.2.3',
    },
    [{ name: 'worker', version: '1.2.3', digest }],
  );
  const lock = await ChartLock.create(local, bytes);
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: {
        mediaType: 'application/vnd.cncf.helm.config.v1+json',
        digest: sha256('{}'),
        size: 2,
      },
      layers: [
        {
          mediaType: 'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
          digest,
          size: bytes.length,
        },
      ],
    }),
  );
  const oci = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest, manifestDigest: sha256(manifest) }],
  );
  return {
    root,
    bytes,
    lock,
    repository,
    manifest,
    oci,
    cache: new ChartCache(root),
    archivePath: join(root, 'archives', digest.slice(7)),
    lockPath: join(root, 'locks', lock.digest.slice(7)),
    manifestPath: join(root, 'manifests', sha256(manifest).slice(7)),
  };
}

test('persists original bytes and recovers local, repository and OCI locks without contacting origins', async (t) => {
  const f = await fixture(t);
  const repo = await ChartLock.create(f.repository, f.bytes);
  const oci = await ChartLock.create(f.oci, f.bytes, f.manifest);
  assert.equal(await f.cache.put(f.lock, f.bytes), f.lock.digest);
  assert.equal(await f.cache.put(repo, f.bytes), repo.digest);
  assert.equal(await f.cache.put(oci, f.bytes, f.manifest), oci.digest);
  assert.equal(await f.cache.put(f.lock, f.bytes), f.lock.digest);
  assert.equal((await readdir(join(f.root, 'archives'))).length, 1);
  assert.equal((await readdir(join(f.root, 'locks'))).length, 3);
  assert.equal((await readdir(join(f.root, 'manifests'))).length, 1);
  assert.equal((await stat(f.archivePath)).mode & 0o777, 0o600);
  const reopened = new ChartCache(f.root);
  for (const lock of [f.lock, repo, oci]) {
    const recovered = await reopened.get(lock.digest);
    assert.equal(recovered.lock.serialize(), lock.serialize());
    assert.deepEqual(recovered.readArchive(), f.bytes);
    assert.deepEqual(recovered.readManifest(), lock === oci ? f.manifest : undefined);
    recovered.readArchive().fill(0);
    recovered.readManifest()?.fill(0);
    assert.deepEqual(recovered.readArchive(), f.bytes);
    assert.deepEqual(recovered.readManifest(), lock === oci ? f.manifest : undefined);
    assert.ok(Object.isFrozen(recovered));
  }
});

test('cache misses never create files or resolve missing content over the network', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_MISS'));
  assert.deepEqual(await readdir(f.root), []);
  await f.cache.put(f.lock, f.bytes);
  await unlink(f.archivePath);
  await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_MISS'));
  assert.deepEqual(await readdir(join(f.root, 'archives')), []);
});

test('rejects corrupted archives on lookup and put, preserving the corrupted bytes for inspection', async (t) => {
  const f = await fixture(t);
  await f.cache.put(f.lock, f.bytes);
  const tampered = Buffer.from('changed');
  await writeFile(f.archivePath, tampered);
  await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_CORRUPT'));
  await assert.rejects(f.cache.put(f.lock, f.bytes), code('CHART_CACHE_CORRUPT'));
  assert.deepEqual(await readFile(f.archivePath), tampered);
});

test('rejects corrupted, noncanonical, BOM-prefixed or substituted locks', async (t) => {
  const f = await fixture(t);
  await f.cache.put(f.lock, f.bytes);
  const alternate = await ChartLock.create(f.repository, f.bytes);
  for (const text of [
    'invalid',
    f.lock.serialize() + '\n',
    '\ufeff' + f.lock.serialize(),
    alternate.serialize(),
  ]) {
    await writeFile(f.lockPath, text);
    await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_CORRUPT'));
  }
  await assert.rejects(f.cache.put(f.lock, f.bytes), code('CHART_CACHE_CORRUPT'));
});

test('rejects missing or changed OCI manifest and mismatched input before publication', async (t) => {
  const f = await fixture(t);
  const lock = await ChartLock.create(f.oci, f.bytes, f.manifest);
  await assert.rejects(
    f.cache.put(lock, f.bytes, Buffer.from('{}')),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.deepEqual(await readdir(f.root), []);
  await f.cache.put(lock, f.bytes, f.manifest);
  await unlink(f.manifestPath);
  await assert.rejects(f.cache.get(lock.digest), code('CHART_CACHE_MISS'));
  await writeFile(f.manifestPath, 'changed');
  await assert.rejects(f.cache.get(lock.digest), code('CHART_CACHE_CORRUPT'));
});

test('rejects unsafe root, category and blob symlinks, hardlinks and invalid digest syntax', async (t) => {
  const f = await fixture(t);
  assert.throws(() => new ChartCache('relative'), code('INVALID_INPUT'));
  await assert.rejects(f.cache.get('sha256:../outside'), code('INVALID_INPUT'));
  const external = join(f.root, 'external');
  await mkdir(external);
  const alias = join(f.root, 'alias');
  await symlink(external, alias);
  await assert.rejects(new ChartCache(alias).put(f.lock, f.bytes), code('CHART_CACHE_UNSAFE'));
  await symlink(external, join(f.root, 'archives'));
  await assert.rejects(f.cache.put(f.lock, f.bytes), code('CHART_CACHE_UNSAFE'));
  assert.deepEqual(await readdir(external), []);
  await unlink(join(f.root, 'archives'));
  await f.cache.put(f.lock, f.bytes);
  const target = join(external, 'archive');
  await writeFile(target, f.bytes);
  await unlink(f.archivePath);
  await symlink(target, f.archivePath);
  await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_UNSAFE'));
  await unlink(f.archivePath);
  await link(target, f.archivePath);
  await assert.rejects(f.cache.get(f.lock.digest), code('CHART_CACHE_UNSAFE'));
});

test('snapshots input before asynchronous verification and rejects forged verified objects', async (t) => {
  const f = await fixture(t);
  const original = Buffer.from(f.bytes);
  const pending = f.cache.put(f.lock, f.bytes);
  f.bytes.fill(0);
  await pending;
  assert.deepEqual((await f.cache.get(f.lock.digest)).readArchive(), original);
  const forged: unknown = Object.create(ChartLock.prototype);
  await assert.rejects(
    Reflect.apply(f.cache.put, f.cache, [forged, original]),
    code('INVALID_INPUT'),
  );
  assert.throws(
    () => Reflect.construct(CachedChart, [f.lock, original, undefined]),
    code('INVALID_INPUT'),
  );
});

test('recovers cached OCI content in a separate process with network permission denied', async (t) => {
  const f = await fixture(t);
  const lock = await ChartLock.create(f.oci, f.bytes, f.manifest);
  await f.cache.put(lock, f.bytes, f.manifest);
  const { execFileSync } = await import('node:child_process');
  // Network permission enforcement was introduced after the earliest supported
  // Node versions. Run this stronger proof on runtimes exposing --allow-net.
  if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) {
    t.skip('Runtime does not provide network permission enforcement');
    return;
  }
  const result = execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=*',
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { once } from 'node:events';
import { ChartCache, TimonelError } from 'timonel';
assert.equal(process.permission.has('net'), false);
const socket = connect(9, '127.0.0.1');
const [error] = await once(socket, 'error');
assert.equal(error.code, 'ERR_ACCESS_DENIED');
const cache = new ChartCache(process.argv[1]);
const recovered = await cache.get(process.argv[2]);
await recovered.lock.verify(recovered.readArchive(), recovered.readManifest());
await assert.rejects(cache.get('sha256:' + '0'.repeat(64)),
  error => error instanceof TimonelError && error.diagnostic.code === 'CHART_CACHE_MISS');
console.log('offline verified');`,
      f.root,
      lock.digest,
    ],
    { encoding: 'utf8', timeout: 15000, cwd: process.cwd() },
  );
  assert.match(result, /offline verified/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  ResolvedChartSource,
  TimonelError,
  type ChartCandidate,
  type ChartSource,
  type ContentDigest,
  type DiagnosticCode,
  type RepositoryChartSource,
} from 'timonel';

function hash(bytes: Uint8Array): ContentDigest {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

const archive = Buffer.from('chart archive fixture');
const manifest = Buffer.from('OCI manifest fixture');
const digest = hash(archive);
const manifestDigest = hash(manifest);
const otherDigest = hash(Buffer.from('other archive'));
const otherManifest = hash(Buffer.from('other manifest'));
const repo: RepositoryChartSource = {
  kind: 'repository',
  repository: 'https://charts.example.invalid/stable/',
  name: 'worker',
  version: '1.2.3',
};

function candidate(version: string, overrides: Partial<ChartCandidate> = {}): ChartCandidate {
  return { name: 'worker', version, digest, ...overrides };
}

function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}

test('resolves an exact version and creates an immutable replayable pin', () => {
  const source = { ...repo };
  const item = candidate('1.2.3');
  const resolved = ResolvedChartSource.resolve(source, [candidate('1.2.4'), item]);
  assert.equal(resolved.version, '1.2.3');
  assert.deepEqual(resolved.source, {
    ...repo,
    repository: 'https://charts.example.invalid/stable',
    digest,
  });
  source.version = '1.2.4';
  assert.equal(resolved.version, '1.2.3');
  assert.ok(ResolvedChartSource.is(resolved));
  assert.equal(ResolvedChartSource.is({ ...resolved }), false);
  assert.ok(Object.isFrozen(resolved) && Object.isFrozen(resolved.source));
  assert.doesNotThrow(() => resolved.verify(archive));
  assert.throws(
    () => resolved.verify(Buffer.from('changed')),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.throws(() => resolved.verify(archive, manifest), code('INVALID_INPUT'));
});

test('never falls back from an absent canonical exact version, including build metadata', () => {
  for (const version of ['1.2.3', '1.2.3+build.1']) {
    assert.throws(
      () =>
        ResolvedChartSource.resolve({ ...repo, version }, [
          candidate('1.2.3+build.2'),
          candidate('1.2.4'),
        ]),
      code('CHART_SOURCE_NOT_FOUND'),
    );
  }
  const resolved = ResolvedChartSource.resolve({ ...repo, version: '1.2.3+build.2' }, [
    candidate('1.2.3+build.2'),
  ]);
  assert.equal(resolved.version, '1.2.3+build.2');
});

test('selects the highest matching version deterministically and excludes unrelated charts', () => {
  const source = { ...repo, version: '^1.2.0' };
  const entries = [
    candidate('1.2.3'),
    candidate('1.4.0'),
    candidate('1.5.0-rc.1'),
    candidate('2.0.0'),
    candidate('1.9.0', { name: 'other' }),
  ];
  const resolved = ResolvedChartSource.resolve(source, entries);
  assert.equal(resolved.version, '1.4.0');
  assert.deepEqual(ResolvedChartSource.resolve(source, [...entries].reverse()), resolved);
  assert.equal(resolved.source.version, '1.4.0');
  assert.equal(
    ResolvedChartSource.resolve(resolved.source, [...entries, candidate('1.8.0')]).version,
    '1.4.0',
  );
});

test('rejects ambiguous matching versions rather than choosing by catalog order', () => {
  const source = { ...repo, version: '^1.2.0' };
  for (const entries of [
    [candidate('1.2.3'), candidate('1.2.3', { digest: otherDigest })],
    [candidate('1.2.3+one'), candidate('1.2.3+two')],
  ]) {
    assert.throws(
      () => ResolvedChartSource.resolve(source, entries),
      code('CHART_SOURCE_AMBIGUOUS'),
    );
    assert.throws(
      () => ResolvedChartSource.resolve(source, [...entries].reverse()),
      code('CHART_SOURCE_AMBIGUOUS'),
    );
  }
  assert.equal(
    ResolvedChartSource.resolve({ ...repo, digest }, [
      candidate('1.2.3', { digest: otherDigest }),
      candidate('1.2.3'),
    ]).digest,
    digest,
  );
});

test('verifies local source pins and rejects multiple distinct local chart candidates', () => {
  const source = { kind: 'local', path: 'charts/worker.tgz' } as const;
  const resolved = ResolvedChartSource.resolve(source, [candidate('1.2.3')]);
  assert.equal(resolved.name, 'worker');
  assert.deepEqual(resolved.source, { ...source, version: '1.2.3', digest });
  assert.throws(
    () => ResolvedChartSource.resolve(source, [candidate('1.2.3'), candidate('1.2.4')]),
    code('CHART_SOURCE_AMBIGUOUS'),
  );
  assert.throws(
    () => ResolvedChartSource.resolve({ ...source, digest: otherDigest }, [candidate('1.2.3')]),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.throws(
    () => ResolvedChartSource.resolve({ ...source, version: '1.2.4' }, [candidate('1.2.3')]),
    code('CHART_SOURCE_NOT_FOUND'),
  );
});

test('pins OCI manifest and archive independently and verifies both byte streams', () => {
  const source = {
    kind: 'oci',
    reference: 'oci://registry.example.invalid/team/worker',
    manifestDigest,
  } as const;
  const resolved = ResolvedChartSource.resolve(source, [candidate('1.2.3', { manifestDigest })]);
  assert.equal(resolved.digest, digest);
  assert.equal(resolved.manifestDigest, manifestDigest);
  assert.deepEqual(resolved.source, { ...source, version: '1.2.3', digest });
  assert.doesNotThrow(() => resolved.verify(archive, manifest));
  assert.throws(() => resolved.verify(archive), code('INVALID_INPUT'));
  assert.throws(
    () => resolved.verify(Buffer.from('wrong'), manifest),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.throws(
    () => resolved.verify(archive, Buffer.from('wrong manifest')),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.throws(
    () =>
      ResolvedChartSource.resolve(source, [candidate('1.2.3', { manifestDigest: otherManifest })]),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.throws(
    () => ResolvedChartSource.resolve(source, [candidate('1.2.3')]),
    code('INVALID_INPUT'),
  );
  assert.throws(
    () =>
      ResolvedChartSource.resolve({ ...source, version: '1.2.4' }, [
        candidate('1.2.3', { manifestDigest }),
      ]),
    code('CHART_SOURCE_NOT_FOUND'),
  );
});

test('rejects embedded credentials, ambiguous origins and malformed URL or path syntax', () => {
  const invalidSources: unknown[] = [
    { ...repo, repository: 'https://user:secret@charts.example.invalid' },
    { ...repo, repository: 'https:///charts.example.invalid' },
    { ...repo, repository: 'https://charts.example.invalid/../stable' },
    { ...repo, repository: 'https://charts.example.invalid?token=secret' },
    { ...repo, repository: 'http://charts.example.invalid' },
    { ...repo, version: 'latest' },
    { ...repo, version: 'v1.2.3' },
    { ...repo, digest: 'sha256:invalid' },
    { ...repo, password: 'secret' },
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker' },
    {
      kind: 'oci',
      reference: 'oci://registry.example.invalid/team/worker:1.2.3',
      version: '1.2.3',
    },
    {
      kind: 'oci',
      reference: 'oci://registry.example.invalid/team/worker@sha256:1234',
      version: '1.2.3',
    },
    { kind: 'local', path: '../worker.tgz' },
    { kind: 'local', path: '/tmp/worker.tgz' },
    { kind: 'local', path: 'charts/worker.tgz', version: '^1.0.0' },
    { kind: 'local', path: 'charts/con.tgz' },
  ];
  for (const source of invalidSources) {
    assert.throws(
      () => Reflect.apply(ResolvedChartSource.resolve, ResolvedChartSource, [source, []]),
      code('INVALID_INPUT'),
    );
  }
});

test('rejects malformed catalog entries and accessors without exposing payloads', () => {
  let called = false;
  const source = {
    ...repo,
    get repository() {
      called = true;
      return 'https://charts.example.invalid';
    },
  };
  assert.throws(() => ResolvedChartSource.resolve(source, []), code('INVALID_INPUT'));
  assert.equal(called, false);
  const item = {
    ...candidate('1.2.3'),
    get digest() {
      called = true;
      return digest;
    },
  };
  assert.throws(() => ResolvedChartSource.resolve(repo, [item]), code('INVALID_INPUT'));
  assert.equal(called, false);
  const sparse = [candidate('1.2.3'), candidate('1.2.4')];
  delete sparse[0];
  assert.throws(() => ResolvedChartSource.resolve(repo, sparse), code('INVALID_INPUT'));
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  assert.throws(() => ResolvedChartSource.resolve(repo, revoked.proxy), code('INVALID_INPUT'));
  assert.throws(() => ResolvedChartSource.resolve(repo, [candidate('1.2')]), code('INVALID_INPUT'));
  assert.throws(
    () => ResolvedChartSource.resolve(repo, [candidate('1.2.3', { manifestDigest })]),
    code('INVALID_INPUT'),
  );
  const valid: ChartSource = repo;
  assert.throws(() => ResolvedChartSource.resolve(valid, []), code('CHART_SOURCE_NOT_FOUND'));
});

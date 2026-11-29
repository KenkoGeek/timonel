import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments, stringify } from 'yaml';
import { gzipSync } from 'node:zlib';
import { TimonelError, ResolvedChartSource, importChart, type DiagnosticCode } from 'timonel';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { acquireLocalChart, acquireRemoteChart } from '../../dist/integrations/helm/acquire.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive, chartMetadata } from '../fixtures/importer/archive.ts';
import { ARCHIVE_LIMITS } from '../../dist/importer/archive.js';
import { httpsFixture } from '../fixtures/importer/https.ts';

function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}

test('acquires a real Helm 4 package and replays the original archive digest', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  const dir = await mkdtemp(join(tmpdir(), 'timonel-import-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chart = join(dir, 'worker');
  await mkdir(join(chart, 'templates'), { recursive: true });
  await writeFile(join(chart, 'Chart.yaml'), chartMetadata);
  await writeFile(join(chart, 'values.yaml'), 'enabled: true\n');
  await writeFile(
    join(chart, 'templates', 'probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  enabled: {{ .Values.enabled | quote }}\n',
  );
  const acquired = await acquireLocalChart(engine, dir, {
    kind: 'local',
    path: 'worker',
    version: '1.2.3',
  });
  assert.equal(acquired.source.name, 'worker');
  const bytes = acquired.readArchive();
  await writeFile(join(dir, 'worker.tgz'), bytes);
  const replay = await acquireLocalChart(engine, dir, {
    kind: 'local',
    path: 'worker.tgz',
    version: '1.2.3',
    digest: acquired.source.digest,
  });
  assert.deepEqual(replay.readArchive(), bytes);
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'no-kubeconfig'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const rendered = await engine.run({
    args: ['template', 'worker', join(dir, 'worker.tgz'), '--dry-run=client'],
    cwd: dir,
    env,
  });
  assert.deepEqual(parseAllDocuments(rendered.stdout)[0]?.toJS(), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'probe' },
    data: { enabled: 'true' },
  });
  await assert.rejects(
    acquireLocalChart(engine, dir, {
      kind: 'local',
      path: 'worker.tgz',
      digest: sha256('different'),
    }),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  const malicious = await chartArchive([{ name: 'worker/../outside', content: 'bad' }]);
  await writeFile(join(dir, 'bad.tgz'), malicious);
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'bad.tgz', digest: sha256(malicious) }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await symlink(join(dir, 'worker.tgz'), join(dir, 'symlink.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'symlink.tgz' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await link(join(dir, 'worker.tgz'), join(dir, 'hardlink.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'hardlink.tgz' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await symlink(join(dir, 'bad.tgz'), join(chart, 'linked.tgz'));
  await assert.rejects(
    acquireLocalChart(engine, dir, { kind: 'local', path: 'worker' }),
    code('CHART_ARCHIVE_UNSAFE'),
  );
});

test('rejects unauthorized network and cross-origin credentials before Helm execution', async () => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  const source = ResolvedChartSource.resolve(
    {
      kind: 'repository',
      repository: 'https://charts.example.invalid',
      name: 'worker',
      version: '1.2.3',
    },
    [{ name: 'worker', version: '1.2.3', digest: sha256('fixture') }],
  );
  await assert.rejects(
    acquireRemoteChart(engine, source, { allowNetwork: false }),
    code('CHART_NETWORK_NOT_AUTHORIZED'),
  );
  const password = 'timonel-test-not-a-real-secret';
  await assert.rejects(
    acquireRemoteChart(engine, source, {
      allowNetwork: true,
      credentials: { origin: 'https://other.example.invalid', username: 'user', password },
    }),
    (error: unknown) => {
      assert.ok(code('INVALID_INPUT')(error));
      assert.ok(!JSON.stringify(error).includes(password));
      assert.ok(!String(error).includes(password));
      return true;
    },
  );
});

test('public import rejects unsafe local sources and pinned malicious content without publishing cache objects', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-import-security-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectRoot = join(dir, 'project');
  const cacheRoot = join(dir, 'cache');
  const outside = join(dir, 'outside');
  await mkdir(projectRoot);
  await mkdir(cacheRoot);
  await mkdir(outside);
  const sentinel = join(outside, 'sentinel');
  await writeFile(sentinel, 'unchanged');
  const good = await chartArchive();
  await writeFile(join(outside, 'worker.tgz'), good);
  await writeFile(join(projectRoot, 'worker.tgz'), good);
  await symlink(outside, join(projectRoot, 'linked'));
  const options = { projectRoot, cacheRoot, helmExecutable: executable };
  await assert.rejects(
    importChart({ kind: 'local', path: '../outside/worker.tgz' }, options),
    code('INVALID_INPUT'),
  );
  await assert.rejects(
    importChart({ kind: 'local', path: 'linked/worker.tgz' }, options),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  await assert.rejects(
    importChart({ kind: 'local', path: 'worker.tgz', digest: sha256('wrong') }, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  await assert.rejects(
    importChart({ kind: 'local', path: 'worker.tgz', version: '2.0.0' }, options),
    code('CHART_SOURCE_NOT_FOUND'),
  );

  const nested = await chartArchive([{ name: 'worker/../outside/sentinel', content: 'changed' }]);
  const fixtures: readonly [string, Buffer, DiagnosticCode][] = [
    ['traversal', nested, 'CHART_ARCHIVE_UNSAFE'],
    [
      'symlink',
      await chartArchive([
        { name: 'worker/unsafe', type: 'symlink', linkname: '../../outside/sentinel' },
      ]),
      'CHART_ARCHIVE_UNSAFE',
    ],
    [
      'nested',
      await chartArchive([{ name: 'worker/charts/child.tgz', content: nested }]),
      'CHART_ARCHIVE_UNSAFE',
    ],
    [
      'expanded-limit',
      gzipSync(Buffer.alloc(ARCHIVE_LIMITS.expandedBytes + 1)),
      'CHART_ARCHIVE_LIMIT',
    ],
  ];
  for (const [name, bytes, expected] of fixtures) {
    const path = name + '.tgz';
    await writeFile(join(projectRoot, path), bytes);
    await assert.rejects(
      importChart({ kind: 'local', path, digest: sha256(bytes) }, options),
      code(expected),
      name,
    );
    assert.deepEqual(await readFile(join(projectRoot, path)), bytes);
    assert.deepEqual(await readdir(cacheRoot), []);
    assert.equal(await readFile(sentinel, 'utf8'), 'unchanged');
  }
  const accepted = await importChart(
    { kind: 'local', path: 'worker.tgz', digest: sha256(good) },
    options,
  );
  assert.deepEqual(accepted.readArchive(), good);
  assert.equal(accepted.source.version, '1.2.3');
});

test('authenticated repository rejects a validly pinned unsafe archive and a substituted body before caching', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const cacheRoot = await mkdtemp(join(tmpdir(), 'timonel-remote-security-'));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const secret = 'fixture-only-token';
  const good = await chartArchive();
  const unsafe = await chartArchive([{ name: 'worker/../escape', content: 'fixture' }]);
  let advertised = unsafe;
  let body = unsafe;
  let downloads = 0;
  const fixture = await httpsFixture(t, (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + secret) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/stable/index.yaml') {
      res.end(
        stringify({
          apiVersion: 'v1',
          entries: {
            worker: [
              {
                name: 'worker',
                version: '1.2.3',
                digest: sha256(advertised).slice(7),
                urls: ['worker.tgz'],
              },
            ],
          },
        }),
      );
    } else if (req.url === '/stable/worker.tgz') {
      downloads++;
      res.end(body);
    } else res.writeHead(404).end();
  });
  const ref = {
    kind: 'repository',
    repository: fixture.origin + '/stable',
    name: 'worker',
    version: '1.2.3',
  } as const;
  const options = {
    cacheRoot,
    helmExecutable: executable,
    remote: {
      allowNetwork: true,
      ca: fixture.ca,
      credentials: { origin: fixture.origin, token: secret },
    },
  };
  await assert.rejects(
    importChart({ ...ref, digest: sha256(unsafe) }, options),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  assert.equal(downloads, 1);
  assert.deepEqual(await readdir(cacheRoot), []);
  advertised = good;
  await assert.rejects(importChart({ ...ref, digest: sha256(good) }, options), (error) => {
    assert.ok(code('CHART_SOURCE_DIGEST_MISMATCH')(error));
    assert.ok(!JSON.stringify(error).includes(secret));
    return true;
  });
  assert.equal(downloads, 2);
  assert.deepEqual(await readdir(cacheRoot), []);
  body = good;
  const chart = await importChart({ ...ref, digest: sha256(good) }, options);
  assert.deepEqual(chart.readArchive(), good);
  assert.equal(downloads, 3);
});

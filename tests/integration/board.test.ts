import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { stringify } from 'yaml';
import { ChartLock, importChart, generateTypes, ImportedChart, TimonelError } from 'timonel';
import { isContentDigest, sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';
import { httpsFixture } from '../fixtures/importer/https.ts';

const schema = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  required: ['enabled'],
  properties: {
    enabled: { type: 'boolean' },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
  },
});
const token = 'board-fixture-token-not-a-real-secret';
const cli = resolve('dist/cli/index.js');

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'timonel-board-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = join(root, 'cache');
  await mkdir(cache);
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const archive = await chartArchive([
    { name: 'worker/values.schema.json', content: schema },
    { name: 'worker/values.yaml', content: 'enabled: true\n' },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  enabled: {{ .Values.enabled | quote }}\n',
    },
  ]);
  await writeFile(join(root, 'worker.tgz'), archive);
  await writeFile(join(root, 'valid.json'), '{"enabled":true}');
  await writeFile(join(root, 'invalid.json'), '{"enabled":false,"port":0}');
  const common = ['--project', root, '--cache', cache, '--json'];
  const run = (args: readonly string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((res, rej) => {
      execFile(
        process.execPath,
        [cli, ...args],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 45000,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, BOARD_FIXTURE_TOKEN: token },
        },
        (error, stdout, stderr) => {
          if (error && typeof error.code !== 'number') {
            rej(error);
            return;
          }
          res({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
        },
      );
    });
  return { root, cache, helm, archive, common, run };
}
async function checkOutput(root: string, stem: string, expected: Uint8Array) {
  const text = await readFile(join(root, stem + '.lock.json'), 'utf8');
  const lock = ChartLock.parse(text);
  assert.equal(lock.source.digest, sha256(expected));
  const declaration = await readFile(join(root, stem + '.d.ts'), 'utf8');
  assert.match(declaration, /readonly "enabled": boolean;/);
  return { lock, declaration };
}
test('local board produces verified types and lock and replays without the original archive or Helm', async (t) => {
  const f = await fixture(t);
  const result = await f.run([
    'board',
    'worker.tgz',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'worker',
    '--values',
    'valid.json',
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const original = await checkOutput(f.root, 'worker', f.archive);
  await original.lock.verify(f.archive);
  const report = JSON.parse(result.stdout);
  assert.equal(report.report.schemaVersion, 1);
  assert.equal(report.lockDigest, original.lock.digest);
  assert.equal(report.validation.valid, true);
  assert.equal(report.declarationDigest, sha256(original.declaration));
  const imported = await importChart(
    { kind: 'cached', lockDigest: original.lock.digest },
    { cacheRoot: f.cache },
  );
  assert.ok(ImportedChart.is(imported));
  assert.equal(generateTypes(imported).declaration, original.declaration);
  assert.ok((await imported.validate({ enabled: true })).valid);
  assert.deepEqual(imported.readArchive(), f.archive);
  imported.readArchive().fill(0);
  assert.deepEqual(imported.readArchive(), f.archive);
  await unlink(join(f.root, 'worker.tgz'));
  const replay = await f.run([
    'board',
    original.lock.digest,
    ...f.common,
    '--offline',
    '--out',
    'replayed',
  ]);
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  const restored = await checkOutput(f.root, 'replayed', f.archive);
  assert.equal(restored.lock.serialize(), original.lock.serialize());
  assert.equal(restored.declaration, original.declaration);
});

test('board refuses implicit network, invalid inputs, destination traversal and overwrite', async (t) => {
  const f = await fixture(t);
  const help = await f.run(['board', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: tl board/);
  assert.deepEqual(await readdir(f.cache), []);
  for (const args of [
    ['board', 'worker.tgz', ...f.common, '--helm', f.helm, '--out', '../outside'],
    ['board', 'worker.tgz', ...f.common, '--helm', f.helm, '--out', 'x', '--out', 'y'],
    ['board', 'worker.tgz', ...f.common, '--helm', f.helm, '--out', 'x', '--unknown'],
  ]) {
    const result = await f.run(args);
    assert.equal(result.code, 2, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).report.outcome, 'invalid-input');
  }
  const remote = await f.run([
    'board',
    'https://example.invalid/repo',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'x',
    '--name',
    'worker',
    '--version',
    '1.2.3',
  ]);
  assert.equal(remote.code, 3, remote.stdout + remote.stderr);
  assert.deepEqual(await readdir(f.cache), []);
  await writeFile(join(f.root, 'existing.lock.json'), 'keep');
  const overwrite = await f.run([
    'board',
    'worker.tgz',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'existing',
  ]);
  assert.equal(overwrite.code, 3);
  assert.equal(await readFile(join(f.root, 'existing.lock.json'), 'utf8'), 'keep');
  assert.ok(!(await readdir(f.root)).includes('existing.d.ts'));
  assert.deepEqual(await readdir(f.cache), []);
});

test('board reports invalid values without publishing project output and preserves missing schema evidence', async (t) => {
  const f = await fixture(t);
  const failure = await f.run([
    'board',
    'worker.tgz',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'rejected',
    '--values',
    'invalid.json',
  ]);
  assert.equal(failure.code, 2, failure.stdout + failure.stderr);
  assert.equal(JSON.parse(failure.stdout).validation.valid, false);
  assert.ok(!(await readdir(f.root)).some((name) => name.startsWith('rejected.')));
  const missing = await chartArchive();
  await writeFile(join(f.root, 'missing.tgz'), missing);
  const incomplete = await f.run([
    'board',
    'missing.tgz',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'missing',
  ]);
  assert.equal(incomplete.code, 4, incomplete.stdout + incomplete.stderr);
  assert.match(await readFile(join(f.root, 'missing.d.ts'), 'utf8'), /export type Values = never;/);
  assert.equal(JSON.parse(incomplete.stdout).unknownRegions[0].reason, 'missing-schema');
});

test('authenticated HTTPS board preserves original bytes and exact pins', async (t) => {
  const f = await fixture(t);
  let requests = 0;
  const server = await httpsFixture(t, (req, res) => {
    requests++;
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/stable/index.yaml')
      res.end(
        stringify({
          apiVersion: 'v1',
          entries: {
            worker: [
              {
                name: 'worker',
                version: '1.2.3',
                digest: sha256(f.archive).slice(7),
                urls: ['worker.tgz'],
              },
            ],
          },
        }),
      );
    else if (req.url === '/stable/worker.tgz') res.end(f.archive);
    else res.writeHead(404).end();
  });
  await writeFile(join(f.root, 'ca.pem'), server.ca);
  const result = await f.run([
    'board',
    server.origin + '/stable',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'remote',
    '--name',
    'worker',
    '--version',
    '^1.0.0',
    '--network',
    '--ca-file',
    'ca.pem',
    '--token-env',
    'BOARD_FIXTURE_TOKEN',
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token));
  const { lock } = await checkOutput(f.root, 'remote', f.archive);
  assert.ok(!lock.serialize().includes(token));
  assert.equal(requests, 3);
  const offline = await f.run([
    'board',
    lock.digest,
    ...f.common,
    '--offline',
    '--out',
    'remote-replay',
  ]);
  assert.equal(offline.code, 0, offline.stdout + offline.stderr);
  assert.equal(requests, 3);
});

test('authenticated OCI board stores the live manifest and replays the entire lock offline', async (t) => {
  const f = await fixture(t);
  const config = Buffer.from(JSON.stringify({ name: 'worker', version: '1.2.3' }));
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: {
        mediaType: 'application/vnd.cncf.helm.config.v1+json',
        size: config.length,
        digest: sha256(config),
      },
      layers: [
        {
          mediaType: 'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
          size: f.archive.length,
          digest: sha256(f.archive),
        },
      ],
    }),
  );
  const base = '/v2/team/worker';
  const content = new Map([
    [base + '/manifests/1.2.3', manifest],
    [base + '/manifests/' + sha256(manifest), manifest],
    [base + '/blobs/' + sha256(config), config],
    [base + '/blobs/' + sha256(f.archive), f.archive],
  ]);
  let requests = 0;
  const server = await httpsFixture(t, (req, res) => {
    requests++;
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end();
      return;
    }
    const bytes = content.get(req.url ?? '');
    if (bytes) res.end(bytes);
    else res.writeHead(404).end();
  });
  await writeFile(join(f.root, 'ca.pem'), server.ca);
  const result = await f.run([
    'board',
    server.origin.replace('https:', 'oci:') + '/team/worker',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'oci',
    '--version',
    '1.2.3',
    '--network',
    '--ca-file',
    'ca.pem',
    '--token-env',
    'BOARD_FIXTURE_TOKEN',
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { lock } = await checkOutput(f.root, 'oci', f.archive);
  assert.equal(lock.source.manifestDigest, sha256(manifest));
  const replay = await importChart(
    { kind: 'cached', lockDigest: lock.digest },
    { cacheRoot: f.cache },
  );
  assert.deepEqual(replay.readManifest(), manifest);
  await replay.lock.verify(replay.readArchive(), replay.readManifest());
  assert.equal(requests, 5);
  const offline = await f.run([
    'board',
    lock.digest,
    ...f.common,
    '--offline',
    '--out',
    'oci-replay',
  ]);
  assert.equal(offline.code, 0, offline.stdout + offline.stderr);
  assert.equal(requests, 5);
  assert.equal(
    (await checkOutput(f.root, 'oci-replay', f.archive)).lock.serialize(),
    lock.serialize(),
  );
  assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token));
});

test('library rejects forged import results and malformed source references without mutation', async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => Reflect.apply(generateTypes, undefined, [{}]),
    (error) => error instanceof TimonelError && error.diagnostic.code === 'INVALID_INPUT',
  );
  assert.equal(ImportedChart.is(Object.create(ImportedChart.prototype)), false);
  let invoked = false;
  const source = Object.defineProperty({}, 'kind', {
    enumerable: true,
    get() {
      invoked = true;
      return 'local';
    },
  });
  await assert.rejects(
    Reflect.apply(importChart, undefined, [source, { cacheRoot: f.cache }]),
    (error) => error instanceof TimonelError && error.diagnostic.code === 'INVALID_INPUT',
  );
  assert.equal(invoked, false);
  assert.deepEqual(await readdir(f.cache), []);
  assert.ok(isContentDigest(sha256(f.archive)));
});

test('rejects invalid remote syntax and malformed values before acquisition', async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'malformed.json'), '{"enabled":true,"enabled":false}');
  const invalidValues = await f.run([
    'board',
    'worker.tgz',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'malformed',
    '--values',
    'malformed.json',
  ]);
  assert.equal(invalidValues.code, 2, invalidValues.stdout);
  assert.equal(
    JSON.parse(invalidValues.stdout).report.diagnostics[0].code,
    'VALUE_VALIDATION_INPUT',
  );
  const invalidOrigin = await f.run([
    'board',
    'https://[bad',
    ...f.common,
    '--helm',
    f.helm,
    '--out',
    'malformed',
    '--name',
    'worker',
    '--version',
    '1.2.3',
    '--network',
  ]);
  assert.equal(invalidOrigin.code, 2, invalidOrigin.stdout);
  assert.deepEqual(await readdir(f.cache), []);
  assert.ok(!(await readdir(f.root)).includes('malformed.d.ts'));
});

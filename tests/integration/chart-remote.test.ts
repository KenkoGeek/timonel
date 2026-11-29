import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { stringify, parseAllDocuments } from 'yaml';
import { ResolvedChartSource, TimonelError, type DiagnosticCode } from 'timonel';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { acquireRemoteChart } from '../../dist/integrations/helm/acquire.js';
import { ChartTransport } from '../../dist/integrations/helm/transport.js';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';
import { httpsFixture } from '../fixtures/importer/https.ts';

const version = '1.2.3';
const username = 'fixture-user';
const password = 'fixture-password-not-a-real-secret';
const basic = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
const token = 'fixture-token-not-a-real-secret';
const manifestMedia = 'application/vnd.oci.image.manifest.v1+json';
const configMedia = 'application/vnd.cncf.helm.config.v1+json';
const layerMedia = 'application/vnd.cncf.helm.chart.content.v1.tar+gzip';
const probe =
  'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  enabled: {{ .Values.enabled | quote }}\n';
function code(expected: DiagnosticCode) {
  return (error: unknown) => error instanceof TimonelError && error.diagnostic.code === expected;
}
async function engine() {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  return HelmEngine.verify(executable);
}
async function fixtureArchive() {
  return chartArchive([
    { name: 'worker/values.yaml', content: 'enabled: true\n' },
    { name: 'worker/templates/probe.yaml', content: probe },
  ]);
}
function repositorySource(origin: string, bytes: Uint8Array) {
  return ResolvedChartSource.resolve(
    { kind: 'repository', repository: origin + '/stable', name: 'worker', version },
    [{ name: 'worker', version, digest: sha256(bytes) }],
  );
}
function index(bytes: Uint8Array, url = 'worker.tgz', chartVersion = version) {
  return stringify({
    apiVersion: 'v1',
    entries: {
      worker: [
        { name: 'worker', version: chartVersion, digest: sha256(bytes).slice(7), urls: [url] },
      ],
    },
  });
}

test('authenticated HTTPS repository downloads original pinned archive and renders with certified Helm', async (t) => {
  const helm = await engine();
  const bytes = await fixtureArchive();
  const requests: string[] = [];
  const fixture = await httpsFixture(t, (req, res) => {
    requests.push(req.url ?? '');
    if (req.headers.authorization !== basic) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="fixture"' }).end();
      return;
    }
    if (req.url === '/stable/index.yaml') res.end(index(bytes));
    else if (req.url === '/stable/worker.tgz') res.end(bytes);
    else res.writeHead(404).end();
  });
  const source = repositorySource(fixture.origin, bytes);
  const options = {
    allowNetwork: true,
    ca: fixture.ca,
    credentials: { origin: fixture.origin, username, password },
  };
  const chart = await acquireRemoteChart(helm, source, options);
  assert.deepEqual(chart.readArchive(), bytes);
  assert.deepEqual(requests, ['/stable/index.yaml', '/stable/worker.tgz']);
  assert.ok(!JSON.stringify(chart).includes(password));
  assert.ok(!JSON.stringify(chart).includes(basic));
  const directory = await mkdtemp(join(tmpdir(), 'timonel-remote-render-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'chart.tgz');
  await writeFile(path, chart.readArchive(), { mode: 0o600 });
  const output = await helm.run({
    args: ['template', 'worker', path, '--dry-run=client'],
    cwd: directory,
    env: { HOME: directory, KUBECONFIG: join(directory, 'missing') },
  });
  assert.deepEqual(parseAllDocuments(output.stdout)[0]?.toJS(), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'probe' },
    data: { enabled: 'true' },
  });
  await assert.rejects(
    acquireRemoteChart(helm, source, {
      ...options,
      credentials: { ...options.credentials, password: 'incorrect' },
    }),
    code('CHART_ACQUISITION_FAILED'),
  );
  await assert.rejects(
    acquireRemoteChart(helm, source, { allowNetwork: true, credentials: options.credentials }),
    code('CHART_ACQUISITION_FAILED'),
  );
});

test('rejects catalog drift, missing exact versions, cross-origin URLs and hostile archives before Helm admission', async (t) => {
  const helm = await engine();
  const bytes = await fixtureArchive();
  const malicious = await chartArchive([{ name: 'worker/../outside', content: 'bad' }]);
  let catalog = index(bytes);
  let body = bytes;
  let downloads = 0;
  const fixture = await httpsFixture(t, (req, res) => {
    if (req.headers.authorization !== basic) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/stable/index.yaml') res.end(catalog);
    else if (req.url === '/stable/worker.tgz') {
      downloads++;
      res.end(body);
    } else res.writeHead(404).end();
  });
  const source = repositorySource(fixture.origin, bytes);
  const options = {
    allowNetwork: true,
    ca: fixture.ca,
    credentials: { origin: fixture.origin, username, password },
  };
  catalog = index(malicious);
  await assert.rejects(
    acquireRemoteChart(helm, source, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  catalog = index(bytes, 'worker.tgz', '1.2.4');
  await assert.rejects(acquireRemoteChart(helm, source, options), code('CHART_SOURCE_NOT_FOUND'));
  catalog = index(bytes, 'https://other.example.invalid/worker.tgz');
  await assert.rejects(acquireRemoteChart(helm, source, options), code('CHART_ACQUISITION_FAILED'));
  assert.equal(downloads, 0);
  catalog = index(bytes);
  body = malicious;
  await assert.rejects(
    acquireRemoteChart(helm, source, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  catalog = index(malicious);
  await assert.rejects(
    acquireRemoteChart(helm, repositorySource(fixture.origin, malicious), options),
    code('CHART_ARCHIVE_UNSAFE'),
  );
  assert.equal(downloads, 2);
});

test('authenticated OCI Distribution endpoints bind manifest, config and chart layer to exact pins', async (t) => {
  const helm = await engine();
  const bytes = await fixtureArchive();
  const config = Buffer.from(JSON.stringify({ name: 'worker', version }));
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: manifestMedia,
      config: { mediaType: configMedia, digest: sha256(config), size: config.length },
      layers: [{ mediaType: layerMedia, digest: sha256(bytes), size: bytes.length }],
    }),
  );
  const base = '/v2/team/worker';
  const manifestPath = base + '/manifests/' + sha256(manifest);
  const configPath = base + '/blobs/' + sha256(config);
  const layerPath = base + '/blobs/' + sha256(bytes);
  const requests: string[] = [];
  let deliveredConfig = config;
  let deliveredManifest = manifest;
  const fixture = await httpsFixture(t, (req, res) => {
    requests.push(req.url ?? '');
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === manifestPath)
      res.writeHead(200, { 'content-type': manifestMedia }).end(deliveredManifest);
    else if (req.url === configPath)
      res.writeHead(200, { 'content-type': configMedia }).end(deliveredConfig);
    else if (req.url === layerPath) res.writeHead(200, { 'content-type': layerMedia }).end(bytes);
    else res.writeHead(404).end();
  });
  const source = ResolvedChartSource.resolve(
    {
      kind: 'oci',
      reference: fixture.origin.replace('https:', 'oci:') + '/team/worker',
      manifestDigest: sha256(manifest),
      version,
    },
    [{ name: 'worker', version, digest: sha256(bytes), manifestDigest: sha256(manifest) }],
  );
  const options = {
    allowNetwork: true,
    ca: fixture.ca,
    credentials: { origin: fixture.origin, token },
  };
  const chart = await acquireRemoteChart(helm, source, options);
  assert.deepEqual(chart.readArchive(), bytes);
  assert.deepEqual(requests, [manifestPath, configPath, layerPath]);
  assert.ok(!JSON.stringify(chart).includes(token));
  deliveredConfig = Buffer.from(config);
  deliveredConfig[0] = 32;
  await assert.rejects(
    acquireRemoteChart(helm, source, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.equal(requests.filter((path) => path === layerPath).length, 1);
  deliveredManifest = Buffer.from(manifest);
  deliveredManifest[0] = 32;
  await assert.rejects(
    acquireRemoteChart(helm, source, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.equal(requests.filter((path) => path === configPath).length, 2);
});

test('bounds declared and chunked bodies, rejects content encodings and redirects without forwarding credentials', async (t) => {
  let targetRequests = 0;
  const target = await httpsFixture(t, (_req, res) => {
    targetRequests++;
    res.end('unexpected');
  });
  const fixture = await httpsFixture(t, (req, res) => {
    if (req.headers.authorization !== basic) {
      res.writeHead(401).end();
      return;
    }
    switch (req.url) {
      case '/declared':
        res.writeHead(200, { 'content-length': 100 }).end('oversized');
        break;
      case '/chunked':
        res.writeHead(200, { 'transfer-encoding': 'chunked' });
        res.write(Buffer.alloc(20));
        res.end(Buffer.alloc(20));
        break;
      case '/redirect':
        res.writeHead(302, { location: target.origin + '/credential-target' }).end();
        break;
      case '/same-origin':
        res.writeHead(302, { location: '/ok' }).end();
        break;
      case '/encoding':
        res.writeHead(200, { 'content-encoding': 'gzip' }).end('encoded');
        break;
      case '/ok':
        res.end('ok');
        break;
      default:
        res.writeHead(401).end(password);
    }
  });
  const transport = new ChartTransport(fixture.origin, {
    allowNetwork: true,
    ca: fixture.ca,
    credentials: { origin: fixture.origin, username, password },
  });
  assert.equal((await transport.get(fixture.origin + '/ok', 32, '*/*')).toString(), 'ok');
  for (const path of ['/declared', '/chunked']) {
    await assert.rejects(
      transport.get(fixture.origin + path, 32, '*/*'),
      code('CHART_ARCHIVE_LIMIT'),
    );
  }
  for (const path of ['/redirect', '/same-origin', '/encoding', '/unauthorized']) {
    await assert.rejects(transport.get(fixture.origin + path, 32, '*/*'), (error) => {
      assert.ok(code('CHART_ACQUISITION_FAILED')(error));
      assert.ok(!JSON.stringify(error).includes(password));
      assert.ok(!String(error).includes(password));
      return true;
    });
  }
  await assert.rejects(
    transport.get(target.origin + '/credential-target', 32, '*/*'),
    code('INVALID_INPUT'),
  );
  assert.equal(targetRequests, 0);
});

test('aborts stalled and truncated transfers, and rejects protocol upgrades', async (t) => {
  let closed = false;
  const fixture = await httpsFixture(t, (req, res) => {
    if (req.url === '/stalled') {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      res.write('partial');
      res.once('close', () => {
        closed = true;
      });
    } else if (req.url === '/truncated') {
      res.writeHead(200, { 'content-length': 100 });
      res.write('partial');
      res.socket?.destroy();
    } else {
      res.writeHead(101, { connection: 'upgrade', upgrade: 'fixture' }).end();
    }
  });
  const transport = new ChartTransport(fixture.origin, {
    allowNetwork: true,
    ca: fixture.ca,
    timeoutMs: 250,
  });
  await assert.rejects(
    transport.get(fixture.origin + '/stalled', 1024, '*/*'),
    code('CHART_ACQUISITION_FAILED'),
  );
  await assert.rejects(
    transport.get(fixture.origin + '/truncated', 1024, '*/*'),
    code('CHART_ACQUISITION_FAILED'),
  );
  await assert.rejects(
    transport.get(fixture.origin + '/upgrade', 1024, '*/*'),
    code('CHART_ACQUISITION_FAILED'),
  );
  assert.ok(closed, 'stalled response connection was closed');
  assert.throws(
    () => new ChartTransport(fixture.origin, { allowNetwork: true, timeoutMs: 30001 }),
    code('INVALID_INPUT'),
  );
});

test('preserves exact bytes in fragmented HTTPS responses across buffer growth boundaries', async (t) => {
  const size = 65_537;
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const fixture = await httpsFixture(t, (_req, res) => {
    res.writeHead(200, { 'transfer-encoding': 'chunked' });
    for (let i = 0; i < bytes.length; i += 17) {
      res.write(bytes.subarray(i, i + 17));
    }
    res.end();
  });
  const transport = new ChartTransport(fixture.origin, {
    allowNetwork: true,
    ca: fixture.ca,
  });
  assert.deepEqual(await transport.get(fixture.origin + '/fragmented', size, '*/*'), bytes);
  await assert.rejects(
    transport.get(fixture.origin + '/fragmented', size - 1, '*/*'),
    code('CHART_ARCHIVE_LIMIT'),
  );
});

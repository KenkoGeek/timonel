import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import { stringify } from 'yaml';
import { TimonelError, type DiagnosticCode, type OciChartSource } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { acquireRemoteChart } from '../../dist/integrations/helm/acquire.js';
import { discoverRemoteSource } from '../../dist/integrations/helm/discovery.js';
import { httpsFixture } from '../fixtures/importer/https.ts';
import { tarBytes } from '../fixtures/importer/archive.ts';
import { gzipSync } from 'node:zlib';

const token = 'discovery-fixture-token';
const manifestMedia = 'application/vnd.oci.image.manifest.v1+json';
const configMedia = 'application/vnd.cncf.helm.config.v1+json';
const layerMedia = 'application/vnd.cncf.helm.chart.content.v1.tar+gzip';
const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

async function archive(version: string) {
  return gzipSync(
    await tarBytes([
      {
        name: 'worker/Chart.yaml',
        content: 'apiVersion: v2\nname: worker\nversion: ' + version + '\n',
      },
      { name: 'worker/values.yaml', content: 'enabled: true\n' },
    ]),
  );
}

async function certifiedEngine() {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  return HelmEngine.verify(executable);
}

test('discovers a repository range from authenticated index and rechecks the exact pin during acquisition', async (t) => {
  const current = await archive('1.4.0');
  const older = await archive('1.2.3');
  const newer = await archive('2.0.0');
  const prerelease = await archive('1.5.0-rc.1');
  const item = (version: string, bytes: Buffer, url: string) => ({
    name: 'worker',
    version,
    digest: sha256(bytes).slice(7),
    urls: [url],
  });
  const selected = item('1.4.0', current, 'worker-1.4.0.tgz');
  const entries = [
    item('2.0.0', newer, 'worker-2.0.0.tgz'),
    item('1.5.0-rc.1', prerelease, 'worker-1.5.0-rc.1.tgz'),
    item('1.2.3', older, 'worker-1.2.3.tgz'),
    selected,
  ];
  let catalog = entries;
  let downloads = 0;
  const server = await httpsFixture(t, (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/stable/index.yaml')
      res.end(stringify({ apiVersion: 'v1', entries: { worker: catalog } }));
    else if (req.url === '/stable/worker-1.4.0.tgz') {
      downloads++;
      res.end(current);
    } else res.writeHead(404).end();
  });
  const options = {
    allowNetwork: true,
    ca: server.ca,
    credentials: { origin: server.origin, token },
  };
  const ref = {
    kind: 'repository',
    repository: server.origin + '/stable',
    name: 'worker',
    version: '^1.2.0',
  } as const;
  const source = await discoverRemoteSource(ref, options);
  assert.equal(source.version, '1.4.0');
  assert.equal(source.digest, sha256(current));
  assert.equal(downloads, 0);
  assert.ok(!JSON.stringify(source).includes(token));
  catalog = [...entries].reverse();
  assert.deepEqual(await discoverRemoteSource(ref, options), source);
  const pinned = await discoverRemoteSource({ ...ref, digest: sha256(older) }, options);
  assert.equal(pinned.version, '1.2.3');
  await assert.rejects(
    discoverRemoteSource({ ...ref, version: '1.4.1' }, options),
    code('CHART_SOURCE_NOT_FOUND'),
  );
  await assert.rejects(
    discoverRemoteSource(ref, { ...options, allowNetwork: false }),
    code('CHART_NETWORK_NOT_AUTHORIZED'),
  );
  const helm = await certifiedEngine();
  assert.deepEqual((await acquireRemoteChart(helm, source, options)).readArchive(), current);
  catalog = [...entries, { ...selected, urls: ['other.tgz'] }];
  await assert.rejects(discoverRemoteSource(ref, options), code('CHART_SOURCE_AMBIGUOUS'));
  catalog = [...entries, { ...selected, urls: [...selected.urls], digest: sha256(older).slice(7) }];
  await assert.rejects(discoverRemoteSource(ref, options), code('CHART_SOURCE_AMBIGUOUS'));
  catalog = entries.map((entry) =>
    entry === selected ? { ...entry, digest: sha256(older).slice(7) } : entry,
  );
  await assert.rejects(
    acquireRemoteChart(helm, source, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
  assert.equal(downloads, 1);
});

async function ociArtifact(version: string) {
  const bytes = await archive(version);
  const config = Buffer.from(JSON.stringify({ name: 'worker', version }));
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: manifestMedia,
      config: { mediaType: configMedia, digest: sha256(config), size: config.length },
      layers: [{ mediaType: layerMedia, digest: sha256(bytes), size: bytes.length }],
    }),
  );
  return { version, bytes, config, manifest };
}

test('discovers OCI exact tags, ranges and digest pins and rejects incomplete or ambiguous catalogs', async (t) => {
  const artifacts = await Promise.all(
    ['1.2.3', '1.4.0+build.1', '1.4.0+build.2', '1.5.0-rc.1', '2.0.0'].map(ociArtifact),
  );
  const older = artifacts[0];
  const chosen = artifacts[1];
  const equal = artifacts[2];
  assert.ok(older && chosen && equal);
  const base = '/v2/team/worker';
  const content = new Map<string, Buffer>();
  for (const artifact of artifacts) {
    content.set(base + '/manifests/' + artifact.version.replace('+', '_'), artifact.manifest);
    content.set(base + '/manifests/' + sha256(artifact.manifest), artifact.manifest);
    content.set(base + '/blobs/' + sha256(artifact.config), artifact.config);
    content.set(base + '/blobs/' + sha256(artifact.bytes), artifact.bytes);
  }
  let tags = ['latest', '1.2.3', '1.4.0_build.1', '1.5.0-rc.1', '2.0.0'];
  let paginated = false;
  let tagRequests = 0;
  const requests: string[] = [];
  const server = await httpsFixture(t, (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end();
      return;
    }
    const path = req.url ?? '';
    requests.push(path);
    if (path === base + '/tags/list') {
      tagRequests++;
      if (paginated) res.setHeader('link', '</v2/team/worker/tags/list?n=2>; rel="next"');
      res.end(JSON.stringify({ name: 'team/worker', tags }));
    } else {
      const bytes = content.get(path);
      if (bytes) res.end(bytes);
      else res.writeHead(404).end();
    }
  });
  const options = {
    allowNetwork: true,
    ca: server.ca,
    credentials: { origin: server.origin, token },
  };
  const ref = {
    kind: 'oci',
    reference: server.origin.replace('https:', 'oci:') + '/team/worker',
    version: '^1.2.0',
  } as const;
  const exact = await discoverRemoteSource({ ...ref, version: chosen.version }, options);
  assert.equal(exact.version, chosen.version);
  assert.equal(exact.manifestDigest, sha256(chosen.manifest));
  assert.equal(tagRequests, 0);
  const range = await discoverRemoteSource(ref, options);
  assert.deepEqual(range, exact);
  const byDigest: OciChartSource = {
    kind: 'oci',
    reference: ref.reference,
    manifestDigest: sha256(chosen.manifest),
  };
  assert.deepEqual(await discoverRemoteSource(byDigest, options), exact);
  assert.equal(tagRequests, 1);
  assert.ok(!requests.some((path) => path === base + '/blobs/' + sha256(chosen.bytes)));
  assert.deepEqual(
    (await acquireRemoteChart(await certifiedEngine(), range, options)).readArchive(),
    chosen.bytes,
  );
  const pinned = await discoverRemoteSource({ ...ref, digest: sha256(older.bytes) }, options);
  assert.equal(pinned.version, older.version);
  tags.push(equal.version.replace('+', '_'));
  await assert.rejects(discoverRemoteSource(ref, options), code('CHART_SOURCE_AMBIGUOUS'));
  paginated = true;
  await assert.rejects(discoverRemoteSource(ref, options), code('CHART_ACQUISITION_FAILED'));
  paginated = false;
  tags = [];
  await assert.rejects(discoverRemoteSource(ref, options), code('CHART_SOURCE_NOT_FOUND'));
  content.set(base + '/manifests/' + chosen.version.replace('+', '_'), older.manifest);
  await assert.rejects(
    discoverRemoteSource({ ...ref, version: chosen.version }, options),
    code('CHART_ACQUISITION_FAILED'),
  );
  content.set(base + '/manifests/' + sha256(chosen.manifest), older.manifest);
  await assert.rejects(
    discoverRemoteSource(byDigest, options),
    code('CHART_SOURCE_DIGEST_MISMATCH'),
  );
});

test('rejects a matching OCI tag set larger than the bounded inspection budget', async (t) => {
  let manifestRequests = 0;
  const server = await httpsFixture(t, (req, res) => {
    if (req.url === '/v2/team/worker/tags/list') {
      res.end(
        JSON.stringify({
          name: 'team/worker',
          tags: Array.from({ length: 33 }, (_, i) => '1.4.0_build.' + i),
        }),
      );
    } else {
      manifestRequests++;
      res.writeHead(404).end();
    }
  });
  await assert.rejects(
    discoverRemoteSource(
      {
        kind: 'oci',
        reference: server.origin.replace('https:', 'oci:') + '/team/worker',
        version: '^1.0.0',
      },
      { allowNetwork: true, ca: server.ca },
    ),
    code('CHART_ARCHIVE_LIMIT'),
  );
  assert.equal(manifestRequests, 0);
});

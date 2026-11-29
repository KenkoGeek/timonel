import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { TestContext } from 'node:test';
import { stringify } from 'yaml';
import { HelmEngine } from '../../../dist/integrations/helm/engine.js';
import { sha256 } from '../../../dist/compiler/digest.js';
import { chartMetadata } from './archive.ts';
import { httpsFixture } from './https.ts';
import type { Values as SupportedValues } from './values-types/supported.js';

/** Package one typed chart and expose its exact bytes through authenticated test origins. */
export async function importCertificationFixture(t: TestContext) {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  const dir = await mkdtemp(join(tmpdir(), 'timonel-us1-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cacheRoot = join(dir, 'cache');
  const chartDir = join(dir, 'worker');
  await mkdir(cacheRoot);
  await mkdir(join(chartDir, 'templates'), { recursive: true });
  const schema = await readFile(new URL('./values-types/supported.json', import.meta.url));
  const declaration = await readFile(
    new URL('./values-types/supported.d.ts', import.meta.url),
    'utf8',
  );
  const values: SupportedValues = {
    enabled: true,
    replicas: 2,
    mode: 'safe',
    endpoints: [{ name: 'api', port: 8080 }],
    labels: { team: 'infra' },
    target: 'worker',
  };
  await writeFile(join(chartDir, 'Chart.yaml'), chartMetadata);
  await writeFile(join(chartDir, 'values.schema.json'), schema);
  await writeFile(join(chartDir, 'values.yaml'), stringify(values));
  await writeFile(
    join(chartDir, 'templates', 'probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  mode: {{ .Values.mode | quote }}\n  port: {{ (index .Values.endpoints 0).port | quote }}\n',
  );
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'absent'),
    HELM_CACHE_HOME: join(dir, 'helm-cache'),
    HELM_CONFIG_HOME: join(dir, 'helm-config'),
    HELM_DATA_HOME: join(dir, 'helm-data'),
  };
  await engine.run({ args: ['lint', chartDir, '--strict'], cwd: dir, env });
  await engine.run({ args: ['package', chartDir, '--destination', dir], cwd: dir, env });
  const filename = 'worker-1.2.3.tgz';
  const path = join(dir, filename);
  const archive = await readFile(path);
  const archiveDigest = sha256(archive);
  const config = Buffer.from(JSON.stringify({ name: 'worker', version: '1.2.3' }));
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: {
        mediaType: 'application/vnd.cncf.helm.config.v1+json',
        digest: sha256(config),
        size: config.length,
      },
      layers: [
        {
          mediaType: 'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
          digest: archiveDigest,
          size: archive.length,
        },
      ],
    }),
  );
  const manifestDigest = sha256(manifest);
  const routes = new Map<string, Uint8Array | string>([
    [
      '/stable/index.yaml',
      stringify({
        apiVersion: 'v1',
        entries: {
          worker: [
            {
              name: 'worker',
              version: '1.2.3',
              digest: archiveDigest.slice(7),
              urls: [filename],
            },
          ],
        },
      }),
    ],
    ['/stable/' + filename, archive],
    ['/v2/team/worker/manifests/1.2.3', manifest],
    ['/v2/team/worker/manifests/' + manifestDigest, manifest],
    ['/v2/team/worker/blobs/' + sha256(config), config],
    ['/v2/team/worker/blobs/' + archiveDigest, archive],
  ]);
  const secret = 'us1-fixture-token-not-a-real-secret';
  let requests = 0;
  const origin = await httpsFixture(t, (req, res) => {
    requests++;
    if (req.headers.authorization !== 'Bearer ' + secret) {
      res.writeHead(401).end();
      return;
    }
    const body = routes.get(req.url ?? '');
    if (body === undefined) res.writeHead(404).end();
    else res.end(body);
  });
  const remote = {
    allowNetwork: true,
    ca: origin.ca,
    credentials: { origin: origin.origin, token: secret },
  };
  return {
    executable,
    engine,
    dir,
    cacheRoot,
    chartDir,
    schema,
    declaration,
    values,
    env,
    filename,
    path,
    archive,
    archiveDigest,
    manifest,
    manifestDigest,
    secret,
    origin,
    remote,
    requestCount: () => requests,
    withdrawRemote: () => routes.clear(),
  };
}

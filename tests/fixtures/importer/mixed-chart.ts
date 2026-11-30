import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ChartCache, ChartLock, ResolvedChartSource, importChart } from 'timonel';
import { sha256 } from '../../../dist/compiler/digest.js';
import { chartArchive } from './archive.ts';

export const schema = {
  type: 'object',
  additionalProperties: false,
  properties: { enabled: { type: 'boolean' }, count: { type: 'integer', minimum: 0 } },
};

export async function fixture(
  t: TestContext,
  schemaDocument: object | undefined = schema,
  extra: NonNullable<Parameters<typeof chartArchive>[0]> = [],
) {
  const root = await mkdtemp(join(tmpdir(), 'timonel-mixed-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = await chartArchive([
    { name: 'worker/values.yaml', content: 'enabled: true\ncount: 0\n' },
    ...(schemaDocument === undefined
      ? []
      : [{ name: 'worker/values.schema.json', content: JSON.stringify(schemaDocument) }]),
    ...extra,
  ]);
  const digest = sha256(bytes);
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
  const source = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [{ name: 'worker', version: '1.2.3', digest, manifestDigest: sha256(manifest) }],
  );
  const lock = await ChartLock.create(source, bytes, manifest);
  await new ChartCache(root).put(lock, bytes, manifest);
  const imported = await importChart(
    { kind: 'cached', lockDigest: lock.digest },
    { cacheRoot: root },
  );
  return { imported, bytes, manifest, lock, cacheRoot: root };
}

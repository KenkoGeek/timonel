import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CapabilityProfile,
  ChartDefinition,
  ChartLock,
  importChart,
  type RigProject,
} from 'timonel';

const project = fileURLToPath(new URL('.', import.meta.url));

export const rig: RigProject = async (environment) => {
  if (environment !== 'production' && environment !== 'qa')
    throw new Error('Unsupported environment');
  const lock = ChartLock.parse(await readFile(join(project, 'worker.lock.json'), 'utf8'));
  const worker = await importChart(
    { kind: 'cached', lockDigest: lock.digest },
    {
      cacheRoot: join(project, 'cache'),
    },
  );
  const platform = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'platform', version: '1.0.0' },
    dependencies: [{ chart: worker, alias: 'primary', conditions: ['primary.enabled'] }],
  });
  return {
    chart: new ChartDefinition({
      kind: 'umbrella',
      metadata: { name: 'fleet', version: '1.0.0' },
      dependencies: [{ chart: platform }],
    }),
    capabilities: new CapabilityProfile({
      kubeVersion: '1.35.0',
      apiVersions: ['example.invalid/v1/Widget'],
    }),
    overlay: {
      platform: { primary: { enabled: true, count: environment === 'production' ? 3 : 1 } },
    },
  };
};

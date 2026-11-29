import { ChartDefinition } from 'timonel';

/** Three nested dependency levels, with repeated aliases and both import forms. */
export function dependencyTree(): ChartDefinition {
  const helpers = new ChartDefinition({
    kind: 'library',
    metadata: { name: 'helpers', version: '1.0.0' },
    values: { global: { region: 'default-region' } },
  });
  const worker = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '2.1.0-rc.1+build.7', appVersion: '0123' },
    values: {
      enabled: true,
      global: { region: 'worker-region' },
      exports: { defaults: { concurrency: 3 } },
      settings: { queues: ['critical', 'normal'], retries: 0, enabled: false },
    },
    dependencies: [{ chart: helpers }],
  });
  const platform = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'platform', version: '1.2.0' },
    values: { primary: { enabled: true }, secondary: { enabled: false } },
    dependencies: [
      {
        chart: worker,
        alias: 'primary',
        conditions: ['primary.enabled', 'fallback.enabled'],
        tags: ['workers'],
        importValues: ['defaults', { child: 'settings', parent: 'workerSettings' }],
      },
      { chart: worker, alias: 'secondary', conditions: ['secondary.enabled'], tags: ['workers'] },
      { chart: worker, alias: 'tagged', tags: ['workers', 'optional'] },
    ],
  });
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: {
      name: 'fleet',
      version: '4.0.0',
      appVersion: '2026-11-29',
      description: 'Native dependency regression fixture',
      home: 'https://example.invalid',
      sources: ['https://example.invalid/source'],
      keywords: ['yes', 'on'],
      maintainers: [{ name: 'Fixture team', email: 'test@example.invalid' }],
      icon: 'https://example.invalid/icon.svg',
      kubeVersion: '>=1.33.0-0',
      deprecated: false,
      annotations: { 'example.invalid/flag': 'false' },
    },
    values: {
      global: { region: 'root-region', account: '00123' },
      tags: { workers: false, optional: false },
    },
    dependencies: [{ chart: platform }],
  });
}

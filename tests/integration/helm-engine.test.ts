import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';
import { ChartDefinition } from '../../dist/contracts/chart.js';
import { compileChartDefinitions } from '../../dist/compiler/dependencies.js';
import { TimonelError } from '../../dist/contracts/diagnostics.js';

test('certified official engine runs offline lint, render and package', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const engine = await HelmEngine.verify(executable);
  assert.equal(engine.version, 'v4.3.2');
  const dir = await mkdtemp(join(tmpdir(), 'timonel-engine-render-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chart = join(dir, 'fleet');
  const env = {
    HOME: dir,
    KUBECONFIG: join(dir, 'missing'),
    HELM_CACHE_HOME: join(dir, 'cache'),
    HELM_CONFIG_HOME: join(dir, 'config'),
    HELM_DATA_HOME: join(dir, 'data'),
  };
  const files = compileChartDefinitions(
    new ChartDefinition({
      kind: 'application',
      metadata: { name: 'fleet', version: '1.0.0' },
      values: { enabled: true },
    }),
  );
  for (const file of files) {
    const path = join(chart, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.content);
  }
  await mkdir(join(chart, 'templates'));
  // Independent test-only oracle; not a public raw template authoring API.
  await writeFile(
    join(chart, 'templates', 'probe.yaml'),
    'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: probe\ndata:\n  enabled: {{ .Values.enabled | quote }}\n',
  );
  const run = (args: readonly string[]) => engine.run({ args, cwd: dir, env });
  assert.match((await run(['lint', chart, '--strict'])).stdout, /0 chart\(s\) failed/);
  const rendered = (await run(['template', 'fleet', chart, '--dry-run=client'])).stdout;
  const resources = parseAllDocuments(rendered);
  assert.equal(resources.length, 1);
  assert.deepEqual(resources[0]?.toJS(), {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'probe' },
    data: { enabled: 'true' },
  });
  assert.match((await run(['package', chart, '--destination', dir])).stdout, /fleet-1\.0\.0\.tgz/);
});

test('rejects a binary modified after engine verification', async (t) => {
  const executable = process.env.TIMONEL_TEST_HELM;
  assert.ok(executable && isAbsolute(executable));
  const dir = await mkdtemp(join(tmpdir(), 'timonel-engine-modified-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const copy = join(dir, 'helm');
  await copyFile(executable, copy);
  await chmod(copy, 0o700);
  const engine = await HelmEngine.verify(copy);
  await writeFile(copy, 'not the certified executable');
  await assert.rejects(
    engine.run({ args: ['version'] }),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'HELM_ENGINE_INTEGRITY_FAILED',
  );
});

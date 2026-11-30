import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { ChartCache, ChartLock, ResolvedChartSource, type ContentDigest } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';
import { chartArchive } from '../fixtures/importer/archive.ts';
import { observeCluster } from '../fixtures/native/cluster-observer.ts';

function runCli(
  cli: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) =>
    execFile(
      process.execPath,
      [cli, ...args],
      {
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 1024 * 1024,
        env,
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') reject(error);
        else resolve({ status: error ? Number(error.code) : 0, stdout, stderr });
      },
    ),
  );
}

function assertInspect(
  stdout: string,
  expected: number,
  artifactDigest: ContentDigest,
  documentCount: number,
): unknown {
  const result: unknown = JSON.parse(stdout);
  assert.ok(
    result &&
      typeof result === 'object' &&
      'report' in result &&
      result.report &&
      typeof result.report === 'object' &&
      'exitCode' in result.report,
  );
  assert.equal(result.report.exitCode, expected);
  assert.ok('lint' in result);
  assert.equal(result.lint, 'pass');
  assert.ok('artifactDigest' in result);
  assert.equal(result.artifactDigest, artifactDigest);
  assert.ok('renders' in result && Array.isArray(result.renders));
  assert.equal(result.renders.length, 2);
  for (const [index, render] of result.renders.entries()) {
    const mode: unknown = render;
    assert.ok(mode && typeof mode === 'object' && 'samplesMatch' in mode);
    assert.equal(mode.samplesMatch, true);
    assert.ok('mode' in mode);
    assert.equal(mode.mode, index === 0 ? 'install' : 'upgrade');
    assert.ok('samples' in mode && Array.isArray(mode.samples));
    assert.equal(mode.samples.length, 2);
    const digests: string[] = [];
    for (const candidate of mode.samples) {
      const sample: unknown = candidate;
      assert.ok(
        sample &&
          typeof sample === 'object' &&
          'artifactDigest' in sample &&
          'renderDigest' in sample &&
          'documentCount' in sample &&
          'rules' in sample,
      );
      assert.equal(sample.artifactDigest, artifactDigest);
      assert.equal(sample.documentCount, documentCount);
      assert.equal(typeof sample.renderDigest, 'string');
      assert.match(String(sample.renderDigest), /^sha256:[a-f0-9]{64}$/);
      digests.push(String(sample.renderDigest));
      assert.deepEqual(sample.rules, [
        { rule: 'resource-envelope', ruleVersion: 1, status: 'pass' },
        { rule: 'unique-declared-identity', ruleVersion: 1, status: 'pass' },
        {
          rule: 'no-inline-secret-data',
          ruleVersion: 1,
          status: expected === 3 ? 'blocked' : 'pass',
        },
      ]);
      if (expected === 3) {
        assert.ok('findings' in sample && Array.isArray(sample.findings));
        assert.ok(
          sample.findings.some(
            (finding: unknown) =>
              finding !== null &&
              typeof finding === 'object' &&
              'code' in finding &&
              finding.code === 'POLICY_SECRET_PAYLOAD',
          ),
        );
      }
    }
    assert.equal(digests[0], digests[1]);
  }
  return result;
}

async function tree(directory: string, prefix = ''): Promise<ReadonlyMap<string, Buffer | null>> {
  const result = new Map<string, Buffer | null>();
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = prefix + entry.name;
    const target = join(directory, entry.name);
    if (entry.isDirectory()) {
      result.set(path + '/', null);
      for (const [name, bytes] of await tree(target, path + '/')) result.set(name, bytes);
    } else {
      assert.ok(entry.isFile(), path);
      result.set(path, await readFile(target));
    }
  }
  return result;
}

function readRegistration(text: string): {
  digest: ContentDigest;
  artifactPath: string;
  reused: boolean;
} {
  const value: unknown = JSON.parse(text);
  assert.ok(
    value &&
      typeof value === 'object' &&
      'digest' in value &&
      typeof value.digest === 'string' &&
      'artifactPath' in value &&
      typeof value.artifactPath === 'string' &&
      'reused' in value &&
      typeof value.reused === 'boolean',
  );
  const digest = value.digest;
  assert.ok(digest.startsWith('sha256:'));
  // Reconstruct a typed digest after validating its complete lexical form.
  const hex = digest.slice(7);
  assert.match(hex, /^[a-f0-9]{64}$/);
  return { digest: `sha256:${hex}`, artifactPath: value.artifactPath, reused: value.reused };
}

test('US2 compiler artifacts are byte-identical across fresh offline processes and project roots', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-us2-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const observer = await observeCluster(t, base);
  const archive = await chartArchive([
    { name: 'worker/values.yaml', content: 'count: 0\n' },
    {
      name: 'worker/values.schema.json',
      content:
        '{"type":"object","additionalProperties":false,"properties":{"count":{"type":"integer"},"global":{"type":"object"}}}',
    },
    {
      name: 'worker/templates/probe.yaml',
      content:
        'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Chart.Name }}\ndata:\n  count: {{ .Values.count | quote }}\n',
    },
  ]);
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
          digest: sha256(archive),
          size: archive.length,
        },
      ],
    }),
  );
  const source = ResolvedChartSource.resolve(
    { kind: 'oci', reference: 'oci://registry.example.invalid/team/worker', version: '1.2.3' },
    [
      {
        name: 'worker',
        version: '1.2.3',
        digest: sha256(archive),
        manifestDigest: sha256(manifest),
      },
    ],
  );
  const lock = await ChartLock.create(source, archive, manifest);
  const fixtureUrl = new URL('../fixtures/native/us2-project.ts', import.meta.url).href;
  const cli = resolve('dist/cli/index.js');
  for (const mode of ['native', 'mixed'] as const) {
    let reference: ReadonlyMap<string, Buffer | null> | undefined;
    let referenceDigest: ContentDigest | undefined;
    let referenceReport: unknown;
    for (const index of [1, 2]) {
      const project = join(base, mode + '-' + index);
      await mkdir(project);
      for (const dir of ['artifacts', 'cache', 'node_modules']) await mkdir(join(project, dir));
      await symlink(resolve('.'), join(project, 'node_modules/timonel'));
      await writeFile(join(project, 'package.json'), '{"type":"module"}');
      if (mode === 'mixed')
        await new ChartCache(join(project, 'cache')).put(lock, archive, manifest);
      const entry =
        'import { certificationProject } from ' +
        JSON.stringify(fixtureUrl) +
        ';\n' +
        'export const rig = () => certificationProject(' +
        JSON.stringify(join(project, 'cache')) +
        (mode === 'mixed' ? ',' + JSON.stringify(lock.digest) : '') +
        ');\n';
      await writeFile(join(project, 'voyage.ts'), entry);
      const rig = async () => {
        const result = await runCli(
          cli,
          [
            'rig',
            '--project',
            project,
            '--entry',
            'voyage.ts',
            '--env',
            'test',
            '--out',
            'artifacts',
            '--offline',
            '--json',
          ],
          observer.environment,
        );
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(result.stderr, '');
        observer.assertNoRequests();
        return readRegistration(result.stdout);
      };
      const registration = await rig();
      assert.equal(registration.reused, false);
      const artifact = join(project, registration.artifactPath);
      const bytes = await tree(artifact);
      if (reference === undefined) {
        reference = bytes;
        referenceDigest = registration.digest;
      } else {
        assert.equal(registration.digest, referenceDigest);
        assert.deepEqual(bytes, reference);
      }
      if (mode === 'mixed') {
        assert.deepEqual(bytes.get('chart/charts/child/charts/worker-1.2.3.tgz'), archive);
        assert.deepEqual(
          bytes.get('evidence/oci/' + sha256(manifest).slice(7) + '.json'),
          manifest,
        );
      } else {
        assert.ok(
          ![...bytes.keys()].some((path) => path.endsWith('.tgz') || path.startsWith('evidence/')),
        );
      }
      const inspect = async (candidate: ReturnType<typeof readRegistration>, expected: number) => {
        const result = await runCli(
          cli,
          [
            'inspect',
            '--project',
            project,
            '--artifact',
            candidate.artifactPath,
            '--digest',
            candidate.digest,
            '--helm',
            helm,
            '--release',
            'fleet',
            '--namespace',
            'fixture',
            '--deny-inline-secret-data',
            '--json',
          ],
          observer.environment,
        );
        assert.equal(result.status, expected, result.stdout + result.stderr);
        assert.equal(result.stderr, '');
        const report = assertInspect(
          result.stdout,
          expected,
          candidate.digest,
          (mode === 'native' ? 6 : 7) + (expected === 3 ? 1 : 0),
        );
        for (const marker of ['synthetic-secret-name', 'synthetic-secret-value', 'policy-probe'])
          assert.ok(!result.stdout.includes(marker));
        observer.assertNoRequests();
        return report;
      };
      const report = await inspect(registration, 0);
      if (index === 1) referenceReport = report;
      else assert.deepEqual(report, referenceReport);
      assert.deepEqual(await tree(artifact), bytes);
      if (index === 1) {
        const repeat = await rig();
        assert.equal(repeat.reused, true);
        assert.equal(repeat.digest, registration.digest);
        // A separately registered policy-negative artifact must fail inspection.
        const negativeEntry =
          'import { certificationProject } from ' +
          JSON.stringify(fixtureUrl) +
          ';\n' +
          'export const rig = () => certificationProject(' +
          JSON.stringify(join(project, 'cache')) +
          ',' +
          (mode === 'mixed' ? JSON.stringify(lock.digest) : 'undefined') +
          ',true);\n';
        await writeFile(join(project, 'voyage.ts'), negativeEntry);
        const negative = await rig();
        assert.notEqual(negative.digest, registration.digest);
        const negativePath = join(project, negative.artifactPath);
        const negativeBytes = await tree(negativePath);
        await inspect(negative, 3);
        assert.deepEqual(await tree(negativePath), negativeBytes);
        assert.deepEqual(await tree(artifact), bytes);
      }
    }
  }
  observer.assertNoRequests();
  t.diagnostic(
    'Observed cluster requests: 0 (including zero mutation requests); GET/POST positive controls passed against the local deny-all endpoint.',
  );
});

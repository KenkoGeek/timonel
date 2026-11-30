import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { parse, parseAllDocuments } from 'yaml';
import { ChartDefinition, CapabilityProfile, buildArtifact, literal, valuesRef } from 'timonel';
import { readChartArchive } from '../../dist/importer/archive.js';
import { sha256 } from '../../dist/compiler/digest.js';

async function put(root: string, path: string, content: string) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

const values = {
  message: 'hello',
  primary: { enabled: true },
  secondary: { enabled: false },
  tags: { workers: false },
};
const data = 'text {{ fail "must remain inert" }}\n';
function definitions() {
  const worker = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.0.0' },
    values: { enabled: true, exports: { defaults: { count: 2 } }, settings: { mode: 'safe' } },
    packaging: {
      notes: [literal('Child note')],
      assets: [
        { path: 'keep.txt', content: 'child retained\n' },
        { path: 'drop.txt', content: 'child omitted\n' },
      ],
      ignoreAssets: ['drop.txt'],
    },
  });
  return new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    values,
    dependencies: [
      {
        chart: worker,
        alias: 'primary',
        conditions: ['primary.enabled', 'fallback.enabled'],
        tags: ['workers'],
        importValues: ['defaults', { child: 'settings', parent: 'imported' }],
      },
      { chart: worker, alias: 'secondary', conditions: ['secondary.enabled'], tags: ['workers'] },
    ],
    packaging: {
      notes: [literal('Message: '), valuesRef<{ message: string }>().field('message')],
      assets: [
        { path: 'settings/data.txt', content: data },
        { path: 'drop.txt', content: 'root omitted\n' },
      ],
      ignoreAssets: ['drop.txt'],
    },
  });
}

function withoutTimestamp(text: string) {
  const lock: unknown = parse(text);
  assert.ok(
    lock &&
      typeof lock === 'object' &&
      'digest' in lock &&
      'dependencies' in lock &&
      'generated' in lock,
  );
  return { digest: lock.digest, dependencies: lock.dependencies };
}

test('HC09 native locks, notes, exact nested ignore rules and assets match real Helm 4.3.2', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-packaging-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_NO_PLUGINS: '1',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: base, env, encoding: 'utf8', timeout: 30000 });
  assert.match(run('version', '--short'), /^v4\.3\.2\+g8346aaa/);
  const root = definitions();
  const options = {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    helmExecutable: helm,
  };
  const artifact = await buildArtifact(root, options);
  assert.deepEqual(await buildArtifact(definitions(), options), artifact);
  const native = join(base, 'native', 'fleet');
  const reference = join(base, 'reference', 'fleet');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    await put(native, file.path, file.content);
  }
  assert.equal(
    await readFile(join(native, '.helmignore'), 'utf8'),
    'assets/drop.txt\ncharts/worker/assets/drop.txt\n',
  );
  assert.equal(
    await readFile(join(native, 'charts/worker/.helmignore'), 'utf8'),
    'assets/drop.txt\n',
  );
  // Independently authored Helm chart metadata, values, notes and assets.
  await put(
    reference,
    'Chart.yaml',
    [
      'apiVersion: v2',
      'name: fleet',
      'version: 1.0.0',
      'type: application',
      'dependencies:',
      '- name: worker',
      '  repository: ""',
      '  version: 1.0.0',
      '  alias: primary',
      '  condition: primary.enabled,fallback.enabled',
      '  tags: [workers]',
      '  import-values: [defaults, {child: settings, parent: imported}]',
      '- name: worker',
      '  repository: ""',
      '  version: 1.0.0',
      '  alias: secondary',
      '  condition: secondary.enabled',
      '  tags: [workers]',
      '',
    ].join('\n'),
  );
  await put(
    reference,
    'values.yaml',
    'message: hello\nprimary: {enabled: true}\nsecondary: {enabled: false}\ntags: {workers: false}\n',
  );
  await put(
    reference,
    'charts/worker/Chart.yaml',
    'apiVersion: v2\nname: worker\nversion: 1.0.0\ntype: application\n',
  );
  await put(
    reference,
    'charts/worker/values.yaml',
    'enabled: true\nexports: {defaults: {count: 2}}\nsettings: {mode: safe}\n',
  );
  await put(reference, 'templates/NOTES.txt', 'Message: {{ .Values.message }}');
  await put(reference, 'charts/worker/templates/NOTES.txt', 'Child note');
  await put(reference, '.helmignore', 'assets/drop.txt\ncharts/worker/assets/drop.txt\n');
  await put(reference, 'charts/worker/.helmignore', 'assets/drop.txt\n');
  await put(reference, 'assets/settings/data.txt', data);
  await put(reference, 'assets/drop.txt', 'root omitted\n');
  await put(reference, 'charts/worker/assets/keep.txt', 'child retained\n');
  await put(reference, 'charts/worker/assets/drop.txt', 'child omitted\n');
  // Upstream computes the lock from the independent declaration.
  run('dependency', 'update', reference, '--skip-refresh');
  const nativeLock = await readFile(join(native, 'Chart.lock'), 'utf8');
  const refLock = await readFile(join(reference, 'Chart.lock'), 'utf8');
  assert.deepEqual(withoutTimestamp(nativeLock), withoutTimestamp(refLock));
  assert.equal(parse(nativeLock).generated, '1970-01-01T00:00:00Z');
  // Helm's dependency build verifies the digest of the generated lock.
  run('dependency', 'build', native, '--skip-refresh');
  assert.equal(await readFile(join(native, 'Chart.lock'), 'utf8'), nativeLock);
  const changed = await readFile(join(native, 'Chart.yaml'), 'utf8');
  await put(
    native,
    'Chart.yaml',
    changed.replace('primary.enabled,fallback.enabled', 'primary.enabled,other.enabled'),
  );
  assert.throws(
    () => run('dependency', 'build', native, '--skip-refresh'),
    /lock file.*out of sync/i,
  );
  await put(native, 'Chart.yaml', changed);
  for (const chart of [native, reference]) {
    assert.match(run('lint', chart, '--strict', '--with-subcharts'), /0 chart\(s\) failed/);
    const rendered = run('template', 'fleet', chart, '--dry-run=client');
    assert.equal(parseAllDocuments(rendered).filter((doc) => doc.toJS() !== null).length, 0);
  }
  const notes = (path: string, ...args: string[]) =>
    run('install', 'fleet', path, '--dry-run=client', '--render-subchart-notes', ...args)
      .split('NOTES:\n')
      .at(-1)
      ?.trim();
  assert.deepEqual(notes(native)?.split('\n').sort(), notes(reference)?.split('\n').sort());
  assert.match(notes(native) ?? '', /Message: hello/);
  assert.match(notes(native) ?? '', /Child note/);
  const override = '{{ fail "literal notes" }}';
  await put(base, 'override.json', JSON.stringify({ message: override }));
  assert.deepEqual(
    notes(native, '-f', join(base, 'override.json'))?.split('\n').sort(),
    notes(reference, '-f', join(base, 'override.json'))?.split('\n').sort(),
  );
  assert.match(
    notes(native, '-f', join(base, 'override.json')) ?? '',
    /\{\{ fail "literal notes" \}\}/,
  );
  assert.throws(() => notes(native, '--set', 'message=42'), /expected string note/);
  await mkdir(join(base, 'packages-native'));
  await mkdir(join(base, 'packages-reference'));
  run('package', native, '--destination', join(base, 'packages-native'));
  run('package', reference, '--destination', join(base, 'packages-reference'));
  const packed = join(base, 'packages-native/fleet-1.0.0.tgz');
  const refPacked = join(base, 'packages-reference/fleet-1.0.0.tgz');
  async function files(path: string) {
    const content = await readFile(path);
    return (await readChartArchive(content, sha256(content))).files;
  }
  const actual = await files(packed);
  const oracle = await files(refPacked);
  const selected = (items: Awaited<ReturnType<typeof files>>) =>
    items
      .filter((file) => file.path.includes('assets/'))
      .map((file) => [file.path, Buffer.from(file.read()).toString('utf8')]);
  assert.deepEqual(selected(actual), selected(oracle));
  assert.deepEqual(selected(actual), [
    ['assets/settings/data.txt', data],
    ['charts/worker/assets/keep.txt', 'child retained\n'],
  ]);
  assert.ok(actual.some((file) => file.path === 'Chart.lock'));
  assert.ok(actual.some((file) => file.path === 'templates/NOTES.txt'));
  assert.deepEqual(notes(packed)?.split('\n').sort(), notes(refPacked)?.split('\n').sort());
  assert.deepEqual(notes(packed)?.split('\n').sort(), notes(native)?.split('\n').sort());
});

test('dependency lock encoding matches Helm with printable Unicode and escaped JSON characters', async (t) => {
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm && isAbsolute(helm));
  const base = await mkdtemp(join(tmpdir(), 'timonel-lock-encoding-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    KUBECONFIG: join(base, 'absent'),
    HELM_NO_PLUGINS: '1',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  const run = (...args: string[]) =>
    execFileSync(helm, args, { cwd: base, env, encoding: 'utf8', timeout: 30000 });
  const worker = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'worker', version: '1.2.3-rc.1+build.7' },
  });
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [
      {
        chart: worker,
        alias: 'primary',
        conditions: ['primary.enabled', 'x.<&>'],
        tags: ['café & <tag>', 'quote"slash\\', '東京', '😀'],
        importValues: ['defaults', { child: 'data.<&>', parent: 'target.café' }],
      },
    ],
  });
  const artifact = await buildArtifact(root, {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
  });
  const native = join(base, 'native', 'fleet');
  const reference = join(base, 'reference', 'fleet');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    await put(native, file.path, file.content);
  }
  // JSON is an independently authored valid YAML input. Its dependency map
  // order differs intentionally from the Go JSON struct field order.
  await put(
    reference,
    'Chart.yaml',
    JSON.stringify({
      name: 'fleet',
      version: '1.0.0',
      apiVersion: 'v2',
      dependencies: [
        {
          alias: 'primary',
          'import-values': ['defaults', { parent: 'target.café', child: 'data.<&>' }],
          tags: ['café & <tag>', 'quote"slash\\', '東京', '😀'],
          condition: 'primary.enabled,x.<&>',
          repository: '',
          version: '1.2.3-rc.1+build.7',
          name: 'worker',
        },
      ],
    }),
  );
  await put(
    reference,
    'charts/worker/Chart.yaml',
    'apiVersion: v2\nname: worker\nversion: 1.2.3-rc.1+build.7\n',
  );
  run('dependency', 'update', reference, '--skip-refresh');
  assert.deepEqual(
    withoutTimestamp(await readFile(join(native, 'Chart.lock'), 'utf8')),
    withoutTimestamp(await readFile(join(reference, 'Chart.lock'), 'utf8')),
  );
  run('dependency', 'build', native, '--skip-refresh');
});

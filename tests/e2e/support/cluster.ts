import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parse } from 'yaml';

const forbidden = new Set([
  '--kubeconfig',
  '--context',
  '--kube-context',
  '--server',
  '--kube-apiserver',
  '--namespace',
  '-n',
  '-s',
  '-A',
  '--all-namespaces',
  '--token',
  '--kube-token',
  '--user',
  '--username',
  '--password',
  '--proxy-url',
  '--kuberc',
  '--cache-dir',
  '--as-user-extra',
  '--request-timeout',
  '--',
  '--cluster',
  '--as',
  '--as-group',
  '--as-uid',
  '--kube-as-user',
  '--kube-as-group',
  '--kube-ca-file',
  '--kube-insecure-skip-tls-verify',
  '--insecure-skip-tls-verify',
  '--client-certificate',
  '--client-key',
  '--certificate-authority',
  '--kube-tls-server-name',
  '--tls-server-name',
  '--post-renderer',
  '--post-renderer-args',
  '--post-renderer-arg',
]);
type Environment = NodeJS.ProcessEnv;

function keys(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function one(value: unknown): Record<string, unknown> {
  assert.ok(Array.isArray(value) && value.length === 1);
  return keys(value[0]);
}

/** Validate a single static certificate-authenticated local Kind context before network access. */
export function validateKubeconfig(source: string, context: string, server: string): void {
  const document = keys(parse(source, { uniqueKeys: true, maxAliasCount: 0 }));
  assert.equal(document['current-context'], context);
  const cluster = one(document.clusters);
  assert.equal(cluster.name, context);
  const settings = keys(cluster.cluster);
  assert.deepEqual(Object.keys(settings).sort(), ['certificate-authority-data', 'server']);
  assert.equal(settings.server, server);
  assert.match(server, /^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/);
  assert.ok(Number(new URL(server).port) > 0);
  assert.ok(
    typeof settings['certificate-authority-data'] === 'string' &&
      settings['certificate-authority-data'].length > 0,
  );
  const selected = one(document.contexts);
  assert.equal(selected.name, context);
  const association = keys(selected.context);
  assert.equal(association.cluster, context);
  assert.equal(association.user, context);
  assert.deepEqual(Object.keys(association).sort(), ['cluster', 'user']);
  const user = one(document.users);
  assert.equal(user.name, context);
  const credentials = keys(user.user);
  assert.deepEqual(Object.keys(credentials).sort(), ['client-certificate-data', 'client-key-data']);
  for (const field of Object.values(credentials))
    assert.ok(typeof field === 'string' && field.length > 0);
}

/** Reject target, credential and execution overrides before spawning a client. */
export function checkArgs(args: readonly string[]): void {
  for (const arg of args) {
    const flag = arg.split('=', 1)[0]!;
    assert.ok(
      !forbidden.has(flag) && !/^-(?:n|s|u|v)[^ -]/.test(flag),
      'Target overrides are not allowed',
    );
  }
}

/** Test-only command adapter; no production operations and no ambient credentials. */
export function connectDisposableCluster(
  namespace: string,
  environment: Environment = process.env,
) {
  assert.match(namespace, /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/);
  const {
    TIMONEL_TEST_HELM: helm,
    TIMONEL_TEST_KUBECTL: kubectl,
    TIMONEL_TEST_RUN_DIR: base,
    TIMONEL_TEST_CLUSTER: cluster,
    TIMONEL_TEST_API_SERVER: server,
    TIMONEL_TEST_WORKLOAD_IMAGE: image,
    TIMONEL_TEST_KUBE_VERSION: kubeVersion = 'v1.37.0',
    KUBECONFIG: config,
  } = environment;
  assert.ok(
    helm &&
      isAbsolute(helm) &&
      kubectl &&
      isAbsolute(kubectl) &&
      base &&
      isAbsolute(base) &&
      cluster &&
      /^timonel-e2e-[0-9a-f]{12}$/.test(cluster) &&
      server,
  );
  assert.equal(config, join(base, 'kubeconfig'));
  assert.equal(image, 'timonel-fixture/busybox:' + cluster);
  assert.ok(config && image);
  const directory = lstatSync(base);
  const file = lstatSync(config);
  assert.ok(directory.isDirectory() && (directory.mode & 0o077) === 0);
  assert.ok(file.isFile() && (file.mode & 0o077) === 0);
  const context = 'kind-' + cluster;
  const original = readFileSync(config, 'utf8');
  validateKubeconfig(original, context, server);
  const env = {
    PATH: environment.PATH ?? '/usr/bin:/bin',
    HOME: base,
    TMPDIR: base,
    KUBECONFIG: config,
    HELM_NO_PLUGINS: '1',
    KUBECTL_KUBERC: 'false',
    HELM_CACHE_HOME: join(base, 'cache'),
    HELM_CONFIG_HOME: join(base, 'config'),
    HELM_DATA_HOME: join(base, 'data'),
  };
  function run(executable: string, args: string[], input?: string) {
    // The runner owns the file. Refuse any change since validating it.
    assert.equal(readFileSync(config!, 'utf8'), original, 'Isolated kubeconfig changed');
    const result = spawnSync(executable, args, {
      env,
      cwd: base,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      ...(input === undefined ? {} : { input }),
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw Object.assign(new Error('Test command failed: ' + result.stderr), {
        stdout: result.stdout,
        stderr: result.stderr,
      });
    return result;
  }
  const kubeInput = (input: string | undefined, ...args: string[]) => {
    checkArgs(args);
    return run(
      kubectl,
      [
        '--kubeconfig',
        config,
        '--context',
        context,
        '--namespace',
        namespace,
        '--request-timeout=90s',
        ...args,
      ],
      input,
    ).stdout;
  };
  const kube = (...args: string[]) => kubeInput(undefined, ...args);
  const h = (...args: string[]) => {
    checkArgs(args);
    const result = run(helm, [
      ...args,
      '--kubeconfig',
      config,
      '--kube-context',
      context,
      '--namespace',
      namespace,
    ]);
    return result.stdout + '\n' + result.stderr;
  };
  assert.equal(kube('config', 'get-contexts', '-o', 'name').trim(), context);
  assert.equal(kube('config', 'current-context').trim(), context);
  const version = JSON.parse(kube('version', '-o', 'json'));
  assert.ok(['v1.34.0', 'v1.35.0', 'v1.36.1', 'v1.37.0'].includes(kubeVersion));
  assert.equal(version.clientVersion.gitVersion, kubeVersion);
  assert.equal(version.serverVersion.gitVersion, kubeVersion);
  const nodes = JSON.parse(kube('get', 'nodes', '-o', 'json'));
  assert.equal(nodes.items.length, 1);
  assert.equal(nodes.items[0].metadata.name, cluster + '-control-plane');
  kube('wait', '--for=condition=Ready', 'nodes', '--all', '--timeout=90s');
  assert.equal(kube('get', '--raw', '/readyz').trim(), 'ok');
  return Object.freeze({ helm, base, image, namespace, kubeVersion, kube, kubeInput, h });
}

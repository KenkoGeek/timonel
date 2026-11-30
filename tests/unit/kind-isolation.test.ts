import assert from 'node:assert/strict';
import test from 'node:test';
import { checkArgs, validateKubeconfig } from '../e2e/support/cluster.ts';

const context = 'kind-timonel-e2e-0123456789ab';
const server = 'https://127.0.0.1:6443';
function fixture() {
  return {
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': context,
    clusters: [{ name: context, cluster: { 'certificate-authority-data': 'test-ca', server } }],
    contexts: [{ name: context, context: { cluster: context, user: context } }],
    users: [
      {
        name: context,
        user: { 'client-certificate-data': 'test-cert', 'client-key-data': 'test-key' },
      },
    ],
  };
}
const validate = (value: unknown, endpoint = server) =>
  validateKubeconfig(JSON.stringify(value), context, endpoint);

test('Kind adapter admits a single static loopback context with inline test credentials', () => {
  assert.doesNotThrow(() => validate(fixture()));
});

test('Kind adapter rejects remote, substituted and ambiguous kubeconfig targets', () => {
  const base = fixture();
  const cases = [
    { ...base, 'current-context': 'production' },
    {
      ...base,
      contexts: [...base.contexts, { name: 'other', context: { cluster: context, user: context } }],
    },
    {
      ...base,
      clusters: [
        {
          name: context,
          cluster: { ...base.clusters[0]!.cluster, server: 'https://127.0.0.1:6444' },
        },
      ],
    },
    {
      ...base,
      clusters: [
        {
          name: context,
          cluster: { ...base.clusters[0]!.cluster, 'proxy-url': 'https://example.invalid' },
        },
      ],
    },
    {
      ...base,
      clusters: [
        {
          name: context,
          cluster: { ...base.clusters[0]!.cluster, 'insecure-skip-tls-verify': true },
        },
      ],
    },
    { ...base, contexts: [{ name: context, context: { cluster: 'production', user: context } }] },
    {
      ...base,
      users: [
        { name: context, user: { ...base.users[0]!.user, exec: { command: 'not-executed' } } },
      ],
    },
    { ...base, users: [{ name: context, user: { token: 'test-token' } }] },
    {
      ...base,
      users: [{ name: context, user: { ...base.users[0]!.user, 'client-key': '/outside/key' } }],
    },
  ];
  for (const value of cases) assert.throws(() => validate(value));
  const remote = 'https://example.invalid:6443';
  assert.throws(() =>
    validate(
      {
        ...base,
        clusters: [{ name: context, cluster: { ...base.clusters[0]!.cluster, server: remote } }],
      },
      remote,
    ),
  );
  assert.throws(() =>
    validateKubeconfig('current-context: one\ncurrent-context: two\n', context, server),
  );
});

test('Kind adapter rejects long and short target, credential, proxy and execution overrides', () => {
  const overrides = [
    ['-s', 'https://example.invalid'],
    ['-s=https://example.invalid'],
    ['-shttps://example.invalid'],
    ['--server=https://example.invalid'],
    ['--kube-apiserver', 'https://example.invalid'],
    ['--kubeconfig=/outside/config'],
    ['--context', 'other'],
    ['--kube-context=other'],
    ['--namespace=other'],
    ['-nother'],
    ['-A'],
    ['--all-namespaces'],
    ['--proxy-url=https://example.invalid'],
    ['--kuberc=/outside/preferences'],
    ['--username=other'],
    ['--password=other'],
    ['--token=other'],
    ['--as-user-extra=key=value'],
    ['--post-renderer=/outside/script'],
    ['--'],
  ];
  for (const args of overrides)
    assert.throws(() => checkArgs(['get', ...args]), /Target overrides/);
  assert.doesNotThrow(() => checkArgs(['get', 'pods', '-o', 'json']));
  assert.doesNotThrow(() =>
    checkArgs(['upgrade', 'fixture', 'chart', '--set', 'mode=normal', '--wait=watcher']),
  );
});

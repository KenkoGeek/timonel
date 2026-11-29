import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateRenderedPolicy, TimonelError, type RenderedPolicyInput } from 'timonel';
import { sha256 } from '../../dist/compiler/digest.js';

const input = (renderedYaml: string): RenderedPolicyInput => ({
  artifactDigest: sha256('artifact'),
  capabilityFingerprint: sha256('profile'),
  renderedYaml,
});
const config = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: example\n';
const secret = 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: sensitive-name\n';

test('reports exact evidence digests and immutable deterministic scoped decisions', () => {
  const source = config + '---\n# empty document\n';
  const a = evaluateRenderedPolicy(input(source));
  assert.equal(a.report.exitCode, 0);
  assert.equal(a.documentCount, 1);
  assert.equal(a.renderDigest, sha256(source));
  assert.deepEqual(a, evaluateRenderedPolicy(input(source)));
  assert.deepEqual(
    a.rules.map((rule) => rule.status),
    ['pass', 'pass'],
  );
  assert.ok([a, a.report, a.rules, a.findings, ...a.rules].every(Object.isFrozen));
  assert.equal(evaluateRenderedPolicy(input('# no resources\n')).report.exitCode, 0);
});

test('blocks duplicate declared identities across versions and marks namespace ambiguity unknown', () => {
  const a = 'apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: sample}\n';
  const b = a.replace('apps/v1', 'apps/v1beta1');
  const duplicate = evaluateRenderedPolicy(input(a + '---\n' + b));
  assert.equal(duplicate.report.exitCode, 3);
  assert.equal(duplicate.findings[0]?.code, 'POLICY_IDENTITY_DUPLICATE');
  const unknown = evaluateRenderedPolicy(
    input(a + '---\n' + b.replace('name: sample', 'name: sample, namespace: other')),
  );
  assert.equal(unknown.report.exitCode, 4);
  assert.equal(unknown.findings[0]?.code, 'POLICY_IDENTITY_UNKNOWN');
  const generated = evaluateRenderedPolicy(
    input(config.replace('name: example', 'generateName: example-')),
  );
  assert.equal(generated.report.exitCode, 4);
});

test('inline core Secret payload rule is opt-in and never exposes names, keys or values', () => {
  const source = secret + 'stringData:\n  secret-key: sensitive-value\n';
  assert.equal(evaluateRenderedPolicy(input(source)).report.exitCode, 0);
  const blocked = evaluateRenderedPolicy(input(source), { denyInlineSecretData: true });
  assert.equal(blocked.report.exitCode, 3);
  assert.equal(blocked.findings[0]?.code, 'POLICY_SECRET_PAYLOAD');
  const serialized = JSON.stringify(blocked);
  for (const sensitive of ['sensitive-name', 'secret-key', 'sensitive-value'])
    assert.ok(!serialized.includes(sensitive));
  assert.equal(
    evaluateRenderedPolicy(input(secret + 'data: {}\n'), { denyInlineSecretData: true }).report
      .exitCode,
    0,
  );
  assert.equal(
    evaluateRenderedPolicy(input(secret + 'data: null\n'), { denyInlineSecretData: true }).report
      .exitCode,
    0,
  );
  assert.equal(
    evaluateRenderedPolicy(input(secret + 'data: malformed\n'), { denyInlineSecretData: true })
      .report.exitCode,
    4,
  );
  assert.equal(
    evaluateRenderedPolicy(
      input(
        secret.replace('apiVersion: v1', 'apiVersion: custom.example/v1') + 'data: {key: value}\n',
      ),
      { denyInlineSecretData: true },
    ).report.exitCode,
    0,
  );
});

test('blocks malformed documents and propagates unsupported evidence to all selected rules', () => {
  for (const source of [
    'apiVersion: [\n',
    config + 'kind: Secret\n',
    'null\n',
    '[]\n',
    'apiVersion: v1\nkind: Pod\n',
  ]) {
    const result = evaluateRenderedPolicy(input(source), { denyInlineSecretData: true });
    assert.equal(result.report.exitCode, 3);
    assert.deepEqual(
      result.rules.map((rule) => rule.status),
      ['blocked', 'unknown', 'unknown'],
    );
  }
  for (const source of [
    config + 'data: &a {foo: bar}\nother: *a\n',
    config + 'data: {1: bar}\n',
    config + 'data: !custom value\n',
    'apiVersion: v1\nkind: List\nitems: []\n',
    config + 'data: {<<: {key: value}}\n',
  ]) {
    const result = evaluateRenderedPolicy(input(source), { denyInlineSecretData: true });
    assert.equal(result.report.exitCode, 4);
    assert.deepEqual(
      result.rules.map((rule) => rule.status),
      ['unknown', 'unknown', 'unknown'],
    );
  }
  const mixed = evaluateRenderedPolicy(
    input(
      config +
        '---\n' +
        config +
        '---\n' +
        config.replace('name: example', 'generateName: example-'),
    ),
  );
  assert.equal(mixed.report.exitCode, 3);
  assert.equal(mixed.rules[1]?.status, 'blocked');
});

test('rejects untrusted option getters, proxies, malformed digests and excessive evidence', () => {
  let accessed = false;
  assert.throws(
    () =>
      evaluateRenderedPolicy(input(config), {
        get denyInlineSecretData() {
          accessed = true;
          return true;
        },
      }),
    TimonelError,
  );
  assert.equal(accessed, false);
  assert.throws(() => evaluateRenderedPolicy(new Proxy(input(config), {})), TimonelError);
  assert.throws(
    () => evaluateRenderedPolicy({ ...input(config), artifactDigest: 'sha256:bad' }),
    TimonelError,
  );
  assert.throws(
    () => evaluateRenderedPolicy(input('x'.repeat(16 * 1024 * 1024 + 1))),
    (e: unknown) => e instanceof TimonelError && e.diagnostic.code === 'POLICY_RENDER_LIMIT',
  );
});

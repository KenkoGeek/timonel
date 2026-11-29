import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'yaml';
import { CapabilityProfile, ChartDefinition, compile, TimonelError, ValueSchema } from 'timonel';

const invalid = (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === 'INVALID_INPUT';

test('snapshots and canonicalizes explicit Helm capabilities', () => {
  const apiVersions = ['example.com/v1/Widget', 'v1/ConfigMap', 'example.com/v1', 'example.com/v1'];
  const profile = new CapabilityProfile({ kubeVersion: '1.35.2-eks.1', apiVersions });
  const equivalent = new CapabilityProfile({
    kubeVersion: 'v1.35.2-eks.1',
    apiVersions: ['v1/ConfigMap', 'example.com/v1', 'example.com/v1/Widget'],
  });
  apiVersions.push('other.example/v1');
  assert.equal(profile.kubeVersion, 'v1.35.2-eks.1');
  assert.equal(profile.helmVersion, 'v4.3.2');
  assert.match(profile.helmCommit, /^[a-f0-9]{40}$/);
  assert.deepEqual(profile.apiVersions, [
    'example.com/v1',
    'example.com/v1/Widget',
    'v1/ConfigMap',
  ]);
  assert.equal(profile.fingerprint, equivalent.fingerprint);
  assert.match(profile.fingerprint, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(
    profile.fingerprint,
    new CapabilityProfile({ kubeVersion: '1.35.2-eks.2', apiVersions: profile.apiVersions })
      .fingerprint,
  );
  assert.notEqual(
    profile.fingerprint,
    new CapabilityProfile({ kubeVersion: profile.kubeVersion }).fingerprint,
  );
  assert.ok(Object.isFrozen(profile) && Object.isFrozen(profile.apiVersions));
  assert.ok(Object.isFrozen(profile.templateArgs()));
  assert.deepEqual(profile.templateArgs(), [
    '--kube-version',
    'v1.35.2-eks.1',
    '--api-versions',
    'example.com/v1',
    '--api-versions',
    'example.com/v1/Widget',
    '--api-versions',
    'v1/ConfigMap',
  ]);
});

test('rejects malformed versions, API tokens and non-data inputs', () => {
  for (const kubeVersion of [
    '',
    '1.35',
    '1.035.0',
    '2.0.0',
    'v1.35.0\n',
    '--help',
    '1.35.0;id',
    '1.35.0-',
  ]) {
    assert.throws(() => new CapabilityProfile({ kubeVersion }), invalid);
  }
  for (const api of [
    '',
    '--debug',
    'example.com/v1,apps/v1',
    'EXAMPLE.com/v1',
    'example.com/',
    'example.com/v1/Widget/extra',
    'example.com/v1/../Widget',
    'example.com/v1\n',
  ]) {
    assert.throws(
      () => new CapabilityProfile({ kubeVersion: '1.35.0', apiVersions: [api] }),
      invalid,
    );
  }
  let getterCalled = false;
  const input = {
    get kubeVersion() {
      getterCalled = true;
      return '1.35.0';
    },
  };
  assert.throws(() => new CapabilityProfile(input), invalid);
  const apis: string[] = [];
  Object.defineProperty(apis, '0', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'v1';
    },
  });
  assert.throws(() => new CapabilityProfile({ kubeVersion: '1.35.0', apiVersions: apis }), invalid);
  assert.throws(
    () =>
      new CapabilityProfile({
        kubeVersion: '1.35.0',
        apiVersions: Object.assign(['v1'], { length: 2 }),
      }),
    invalid,
  );
  assert.throws(
    () =>
      new CapabilityProfile({
        kubeVersion: '1.35.0',
        apiVersions: Array.from({ length: 4097 }, () => 'v1'),
      }),
    invalid,
  );
  assert.equal(getterCalled, false);
  assert.equal(CapabilityProfile.is(Object.create(CapabilityProfile.prototype)), false);
  assert.equal(
    CapabilityProfile.is(new Proxy(new CapabilityProfile({ kubeVersion: '1.35.0' }), {})),
    false,
  );
});

test('compiles an immutable overlay with explicit capabilities independent of chart bytes', async () => {
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    values: { count: 1 },
    valuesSchema: ValueSchema.read(
      Buffer.from(
        '{"type":"object","required":["count"],"properties":{"count":{"type":"integer","minimum":0}},"additionalProperties":false}',
      ),
    ),
  });
  const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const second = new CapabilityProfile({ kubeVersion: '1.36.0', apiVersions: ['example.com/v1'] });
  const overlay = { count: 2 };
  const pending = compile(root, { capabilities, overlay });
  overlay.count = 5;
  const output = await pending;
  const other = await compile(root, { capabilities: second, overlay: { count: 2 } });
  assert.equal(output.capabilities, capabilities);
  assert.equal(other.capabilities, second);
  assert.notEqual(output.capabilities.fingerprint, other.capabilities.fingerprint);
  assert.deepEqual(output.files, other.files);
  assert.ok(Object.isFrozen(output) && Object.isFrozen(output.files));
  const values = output.files.find((file) => file.path === 'values.yaml');
  assert.ok(values && 'content' in values);
  assert.deepEqual(parse(values.content), { count: 2 });
  assert.deepEqual(root.values, { count: 1 });
  await assert.rejects(
    compile(root, { capabilities, overlay: { count: -1 } }),
    (error: unknown) =>
      error instanceof TimonelError && error.diagnostic.code === 'CHART_NATIVE_VALUES_BLOCKED',
  );
  let getterCalled = false;
  await assert.rejects(
    compile(root, {
      get capabilities() {
        getterCalled = true;
        return capabilities;
      },
    }),
    invalid,
  );
  assert.equal(getterCalled, false);
});

test('rejects revoked capability proxies without invoking traps or throwing native errors', async () => {
  const profile = new CapabilityProfile({ kubeVersion: '1.35.0' });
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'probe', version: '1.0.0' },
  });
  let called = false;
  const revocable = Proxy.revocable(profile, {
    get() {
      called = true;
      throw new Error('unexpected trap');
    },
    has() {
      called = true;
      throw new Error('unexpected trap');
    },
  });
  assert.equal(CapabilityProfile.is(revocable.proxy), false);
  await assert.rejects(compile(root, { capabilities: revocable.proxy }), invalid);
  revocable.revoke();
  assert.equal(CapabilityProfile.is(revocable.proxy), false);
  await assert.rejects(compile(root, { capabilities: revocable.proxy }), invalid);
  assert.equal(called, false);
  assert.equal(CapabilityProfile.is(profile), true);
});

test('rejects subclass construction and forged profiles; capability flags cannot be replaced', async () => {
  class ForgedProfile extends CapabilityProfile {
    override templateArgs(): readonly string[] {
      return ['--unexpected-flag'];
    }
  }
  const options = { kubeVersion: '1.35.0', apiVersions: ['example.com/v1/Widget'] };
  const profile = new CapabilityProfile(options);
  assert.throws(() => new ForgedProfile(options), invalid);
  assert.throws(() => Reflect.construct(CapabilityProfile, [options], ForgedProfile), invalid);
  const forged = Object.create(ForgedProfile.prototype);
  assert.equal(CapabilityProfile.is(forged), false);
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'probe', version: '1.0.0' },
  });
  await assert.rejects(compile(root, { capabilities: forged }), invalid);
  assert.equal(
    Reflect.set(profile, 'templateArgs', () => ['--unexpected-flag']),
    false,
  );
  assert.equal(
    Reflect.set(CapabilityProfile.prototype, 'templateArgs', () => ['--unexpected-flag']),
    false,
  );
  assert.equal(
    Reflect.set(CapabilityProfile, 'is', () => true),
    false,
  );
  assert.equal(Reflect.setPrototypeOf(profile, ForgedProfile.prototype), false);
  const flags = profile.templateArgs();
  assert.equal(Reflect.set(flags, 0, '--unexpected-flag'), false);
  const result = await compile(root, { capabilities: profile });
  assert.equal(result.capabilities, profile);
  assert.deepEqual(result.capabilities.templateArgs(), [
    '--kube-version',
    'v1.35.0',
    '--api-versions',
    'example.com/v1/Widget',
  ]);
  assert.equal(profile.fingerprint, new CapabilityProfile(options).fingerprint);
});

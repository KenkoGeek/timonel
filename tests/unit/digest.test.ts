import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalJson,
  digestCanonical,
  isContentDigest,
  sha256,
  verifyDigest,
  type CanonicalValue,
} from '../../dist/compiler/digest.js';
import { TimonelError } from '../../dist/contracts/diagnostics.js';

test('uses stable UTF-16 key order even for integer-like keys and nested arrays', () => {
  const left = { z: [{ b: 2, a: 1 }, false, null], '2': 'two', '10': 'ten' };
  const right = { '10': 'ten', '2': 'two', z: [{ a: 1, b: 2 }, false, null] };
  assert.equal(canonicalJson(left), '{"10":"ten","2":"two","z":[{"a":1,"b":2},false,null]}');
  assert.equal(canonicalJson(left), canonicalJson(right));
  assert.equal(digestCanonical(left), digestCanonical(right));
  assert.notEqual(
    digestCanonical(left),
    digestCanonical({ ...right, z: [false, null, { a: 1, b: 2 }] }),
  );
});

test('matches the RFC 8785 property sorting example', () => {
  const input = {
    '\u20ac': 'Euro Sign',
    '\r': 'Carriage Return',
    '\ufb33': 'Hebrew Letter Dalet With Dagesh',
    '1': 'One',
    '😀': 'Emoji: Grinning Face',
    '\u0080': 'Control',
    ö: 'Latin Small Letter O With Diaeresis',
  };
  assert.equal(
    canonicalJson(input),
    '{"\\r":"Carriage Return","1":"One","\u0080":"Control","ö":"Latin Small Letter O With Diaeresis","€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}',
  );
});

test('preserves primitive distinctions and normalizes negative zero according to JSON', () => {
  assert.equal(
    canonicalJson([false, 0, -0, '', null, 0.000001, 1e-7]),
    '[false,0,0,"",null,0.000001,1e-7]',
  );
  assert.notEqual(digestCanonical('0'), digestCanonical(0));
  assert.notEqual(digestCanonical('é'), digestCanonical('e\u0301'));
  assert.notEqual(digestCanonical({ a: null }), digestCanonical({}));
});

test('matches known SHA-256 vectors and exact binary bytes', () => {
  assert.equal(
    sha256(''),
    'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    sha256('abc'),
    'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(sha256(Buffer.from('abc')), sha256('abc'));
  assert.equal(
    sha256(new Uint8Array([0, 255, 1])),
    'sha256:47ffa3ea45a70b8a41c2c0825df323c00a8b7a01c1ea06083cc41dddcc001123',
  );
  assert.notEqual(sha256('abc\n'), sha256('abc'));
});

test('validates exact digest spelling and detects modified content', () => {
  const digest = sha256('content');
  assert.ok(isContentDigest(digest));
  assert.ok(verifyDigest('content', digest));
  assert.equal(verifyDigest('changed', digest), false);
  for (const invalid of [
    '',
    digest.toUpperCase(),
    digest + '\n',
    digest.slice(7),
    'sha512:' + digest.slice(7),
    null,
    {},
  ]) {
    assert.equal(isContentDigest(invalid), false);
    assert.throws(() => Reflect.apply(verifyDigest, undefined, ['content', invalid]), TimonelError);
  }
});

test('rejects unsupported data rather than silently dropping or coercing it', () => {
  const sparse: CanonicalValue[] = [];
  sparse.length = 1;
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const invalid = [
    undefined,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    1n,
    Symbol(),
    () => 0,
    new Date(),
    new Map(),
    new Uint8Array(),
    { key: undefined },
    sparse,
    cycle,
    '\ud800',
    { '\ud800': 1 },
    { [Symbol()]: 1 },
  ];
  for (const value of invalid)
    assert.throws(() => Reflect.apply(canonicalJson, undefined, [value]), TimonelError);
  assert.throws(() => sha256('\ud800'), TimonelError);
  assert.throws(() => Reflect.apply(sha256, undefined, [new Uint16Array([1])]), TimonelError);
});

test('rejects accessors, proxies, custom serializers and hidden properties without invoking them', () => {
  let executed = 0;
  const getter = {
    get secret() {
      executed++;
      return 'secret';
    },
  };
  const serializer = {
    toJSON() {
      executed++;
      return 'secret';
    },
  };
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        executed++;
        return [];
      },
    },
  );
  const hidden = Object.defineProperty({}, 'hidden', { value: 1 });
  for (const input of [getter, serializer, proxy, hidden]) {
    assert.throws(() => Reflect.apply(canonicalJson, undefined, [input]), TimonelError);
  }
  assert.equal(executed, 0);
});

test('supports shared data but rejects excessive nesting', () => {
  const shared = { x: 1 };
  assert.equal(canonicalJson([shared, shared]), '[{"x":1},{"x":1}]');
  let deep: CanonicalValue = null;
  for (let i = 0; i < 130; i++) deep = [deep];
  assert.throws(() => canonicalJson(deep), TimonelError);
});

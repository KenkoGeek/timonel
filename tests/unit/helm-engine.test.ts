import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TimonelError } from '../../dist/contracts/diagnostics.js';
import {
  assertCertifiedVersion,
  assertRequiredHelp,
  certifiedBinaryDigest,
  HELM_COMMIT,
  HELM_VERSION,
} from '../../dist/integrations/helm/certification.js';
import { HelmEngine } from '../../dist/integrations/helm/engine.js';

test('accepts only the exact stable version, clean tree and pinned source revision', () => {
  assert.doesNotThrow(() => assertCertifiedVersion(HELM_VERSION + '|' + HELM_COMMIT + '|clean'));
  for (const version of ['v3.19.0', 'v4.3.1', 'v4.3.3', 'v4.3.2-rc.1', 'v5.0.0', '4.3.2']) {
    assert.throws(
      () => assertCertifiedVersion(version + '|' + HELM_COMMIT + '|clean'),
      TimonelError,
    );
  }
  assert.throws(() => assertCertifiedVersion(HELM_VERSION + '|wrong|clean'), TimonelError);
  assert.throws(
    () => assertCertifiedVersion(HELM_VERSION + '|' + HELM_COMMIT + '|dirty'),
    TimonelError,
  );
  assert.throws(() => assertCertifiedVersion('unexpected output'), TimonelError);
});

test('rejects platform combinations not pinned in the certification policy', () => {
  assert.match(certifiedBinaryDigest('darwin', 'arm64'), /^sha256:[0-9a-f]{64}$/);
  assert.match(certifiedBinaryDigest('linux', 'x64'), /^sha256:[0-9a-f]{64}$/);
  assert.throws(() => certifiedBinaryDigest('win32', 'x64'), TimonelError);
  assert.throws(() => certifiedBinaryDigest('linux', 'arm64'), TimonelError);
});

test('checks exact flag declarations and required semantics, not incidental mentions', () => {
  const command = { args: ['upgrade'], flags: ['--server-side', '--wait'], fragments: ['"auto"'] };
  assert.doesNotThrow(() =>
    assertRequiredHelp(command, '  --server-side string default "auto"\n  -w, --wait strategy'),
  );
  for (const output of [
    'example: --server-side auto\n  --wait strategy',
    '  --server-side-extra string "auto"\n  --wait strategy',
    '  --server-side string true\n  --wait strategy',
    '  --server-side string "auto"\n  --wait-for-jobs',
  ])
    assert.throws(() => assertRequiredHelp(command, output), TimonelError);
});

test('rejects untrusted or forged executables before any invocation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'timonel-engine-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, 'executed');
  const fake = join(dir, 'helm');
  await writeFile(
    fake,
    '#!/bin/sh\ntouch "' + marker + '"\nprintf "' + HELM_VERSION + '|' + HELM_COMMIT + '|clean"\n',
    { mode: 0o700 },
  );
  await symlink(fake, join(dir, 'symlink'));
  for (const executable of [fake, join(dir, 'symlink'), join(dir, 'absent'), dir, 'helm']) {
    await assert.rejects(HelmEngine.verify(executable), TimonelError);
  }
  await assert.rejects(access(marker));
  assert.throws(
    () => Reflect.construct(HelmEngine, [Symbol(), fake, 'sha256:forged']),
    TimonelError,
  );
});

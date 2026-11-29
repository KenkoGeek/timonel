import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { resolveProjectFile, writeAtomicFile } from '../../dist/compiler/filesystem.js';
import { TimonelError } from '../../dist/contracts/diagnostics.js';

async function fixture(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'timonel-fs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'charts'));
  return root;
}

test('resolves a regular file or missing leaf in an existing canonical project directory', async (t) => {
  const root = await fixture(t);
  const expected = join(await realpath(root), 'charts', 'Chart.yaml');
  assert.equal(await resolveProjectFile(root, 'charts/Chart.yaml'), expected);
  await writeFile(expected, 'chart');
  assert.equal(await resolveProjectFile(root, 'charts/Chart.yaml'), expected);
});

test('rejects traversal, platform-specific aliases and control characters', async (t) => {
  const root = await fixture(t);
  for (const path of [
    '',
    '.',
    '..',
    '../escape',
    'charts/../escape',
    '/escape',
    'charts//file',
    'charts/',
    'C:/escape',
    'C:escape',
    'charts\\escape',
    '\\\\server\\share',
    'charts/evil\0name',
    'charts/evil\nname',
    'charts/NUL.txt',
    'charts/CON',
    'charts/file.',
    'charts/file ',
    'charts/stream:alt',
  ]) {
    await assert.rejects(resolveProjectFile(root, path), TimonelError);
    await assert.rejects(writeAtomicFile(root, path, 'untrusted'), TimonelError);
  }
  await assert.rejects(resolveProjectFile('relative', 'Chart.yaml'), TimonelError);
  assert.deepEqual(await readdir(join(root, 'charts')), []);
});

test('rejects symlink roots, intermediate directories and leaf paths, including dangling links', async (t) => {
  const root = await fixture(t);
  const outside = await fixture(t);
  const target = join(outside, 'charts', 'outside.yaml');
  await writeFile(target, 'outside');
  await symlink(outside, join(root, 'linked-root'), 'dir');
  await symlink(join(outside, 'charts'), join(root, 'charts', 'linked-dir'), 'dir');
  await symlink(target, join(root, 'charts', 'linked-file'), 'file');
  await symlink(join(outside, 'missing'), join(root, 'charts', 'dangling'), 'file');
  await assert.rejects(
    resolveProjectFile(join(root, 'linked-root'), 'charts/outside.yaml'),
    TimonelError,
  );
  for (const path of ['charts/linked-dir/outside.yaml', 'charts/linked-file', 'charts/dangling']) {
    await assert.rejects(resolveProjectFile(root, path), TimonelError);
    await assert.rejects(writeAtomicFile(root, path, 'bad', { overwrite: true }), TimonelError);
  }
  assert.equal(await readFile(target, 'utf8'), 'outside');
});

test('rejects directories, non-directory parents and missing parents', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'file'), 'regular');
  for (const path of ['charts', 'file/child', 'missing/child']) {
    await assert.rejects(resolveProjectFile(root, path), TimonelError);
    await assert.rejects(writeAtomicFile(root, path, 'bad'), TimonelError);
  }
});

test('publishes complete bytes and rejects accidental replacement', async (t) => {
  const root = await fixture(t);
  const target = join(root, 'charts', 'Chart.yaml');
  const bytes = new Uint8Array([0, 255, 1, 42]);
  await writeAtomicFile(root, 'charts/Chart.yaml', bytes);
  assert.deepEqual(await readFile(target), Buffer.from(bytes));
  if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o077, 0);
  await assert.rejects(writeAtomicFile(root, 'charts/Chart.yaml', 'new'), TimonelError);
  assert.deepEqual(await readFile(target), Buffer.from(bytes));
  await writeAtomicFile(root, 'charts/Chart.yaml', 'new', { overwrite: true });
  assert.equal(await readFile(target, 'utf8'), 'new');
  assert.deepEqual(await readdir(join(root, 'charts')), ['Chart.yaml']);
});

test('stream failures after a partial write preserve an existing artifact and clean up', async (t) => {
  const root = await fixture(t);
  const target = join(root, 'charts', 'Chart.yaml');
  await writeFile(target, 'original');
  async function* failingContent(): AsyncIterable<Uint8Array> {
    yield Buffer.from('partially written');
    assert.equal(await readFile(target, 'utf8'), 'original');
    throw new Error('simulated producer failure');
  }
  await assert.rejects(
    writeAtomicFile(root, 'charts/Chart.yaml', failingContent(), { overwrite: true }),
    TimonelError,
  );
  assert.equal(await readFile(target, 'utf8'), 'original');
  await assert.rejects(writeAtomicFile(root, 'charts/new.yaml', failingContent()), TimonelError);
  assert.deepEqual(await readdir(join(root, 'charts')), ['Chart.yaml']);
});

test('cancellation after a written chunk prevents publication', async (t) => {
  const root = await fixture(t);
  const controller = new AbortController();
  async function* content(): AsyncIterable<Uint8Array> {
    yield Buffer.from('first');
    controller.abort();
    yield Buffer.from('second');
  }
  await assert.rejects(
    writeAtomicFile(root, 'charts/Chart.yaml', content(), { signal: controller.signal }),
    TimonelError,
  );
  assert.deepEqual(await readdir(join(root, 'charts')), []);
  await assert.rejects(
    writeAtomicFile(root, 'charts/Chart.yaml', 'data', { signal: AbortSignal.abort() }),
    TimonelError,
  );
  assert.deepEqual(await readdir(join(root, 'charts')), []);
});

test('concurrent exclusive publications never overwrite each other or expose partial content', async (t) => {
  const root = await fixture(t);
  const values = ['first'.repeat(4096), 'second'.repeat(4096)];
  const result = await Promise.allSettled(
    values.map((value) => writeAtomicFile(root, 'charts/Chart.yaml', value)),
  );
  assert.equal(result.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(result.filter((entry) => entry.status === 'rejected').length, 1);
  const winner = result.findIndex((entry) => entry.status === 'fulfilled');
  assert.equal(await readFile(join(root, 'charts', 'Chart.yaml'), 'utf8'), values[winner]);
  assert.deepEqual(await readdir(join(root, 'charts')), ['Chart.yaml']);
});

test('writes multiple chunks in order without exposing the target early', async (t) => {
  const root = await fixture(t);
  const target = join(root, 'charts', 'Chart.yaml');
  async function* content(): AsyncIterable<Uint8Array> {
    yield Buffer.from('first');
    await assert.rejects(readFile(target));
    yield Buffer.from('second');
    await assert.rejects(readFile(target));
    yield Buffer.from('third');
  }
  await writeAtomicFile(root, 'charts/Chart.yaml', content());
  assert.equal(await readFile(target, 'utf8'), 'firstsecondthird');
  assert.deepEqual(await readdir(join(root, 'charts')), ['Chart.yaml']);
});

test('preserves the original failure and reports incomplete cleanup without unlinking a replacement', async (t) => {
  const root = await fixture(t);
  const directory = join(root, 'charts');
  const target = join(directory, 'Chart.yaml');
  await writeFile(target, 'original');
  const producerError = new Error('private producer details');
  let replacement: string | undefined;
  async function* content(): AsyncIterable<Uint8Array> {
    yield Buffer.from('partial');
    const temporary = (await readdir(directory)).find((name) => name.startsWith('.timonel-'));
    assert.ok(temporary);
    replacement = join(directory, temporary);
    await rename(replacement, join(directory, 'moved-original'));
    await writeFile(replacement, 'unrelated file');
    throw producerError;
  }
  await assert.rejects(
    writeAtomicFile(root, 'charts/Chart.yaml', content(), { overwrite: true }),
    (error: unknown) => {
      assert.ok(error instanceof TimonelError);
      assert.equal(error.diagnostic.code, 'INCOMPLETE_EVIDENCE');
      assert.ok(error.cause instanceof AggregateError);
      const original: unknown = error.cause.errors[0];
      assert.ok(original instanceof TimonelError);
      assert.equal(original.cause, producerError);
      assert.doesNotMatch(JSON.stringify(error), /private producer details/);
      return true;
    },
  );
  assert.ok(replacement);
  assert.equal(await readFile(replacement, 'utf8'), 'unrelated file');
  assert.equal(await readFile(target, 'utf8'), 'original');
});

test('rejects a target replaced before publication even with overwrite enabled', async (t) => {
  const root = await fixture(t);
  const directory = join(root, 'charts');
  const target = join(directory, 'Chart.yaml');
  await writeFile(target, 'original');
  async function* content(): AsyncIterable<Uint8Array> {
    yield Buffer.from('candidate');
    await writeFile(join(directory, 'replacement'), 'concurrent update');
    await rename(join(directory, 'replacement'), target);
  }
  await assert.rejects(
    writeAtomicFile(root, 'charts/Chart.yaml', content(), { overwrite: true }),
    (error: unknown) => {
      assert.ok(error instanceof TimonelError);
      assert.equal(error.diagnostic.code, 'BLOCKING_FINDING');
      return true;
    },
  );
  assert.equal(await readFile(target, 'utf8'), 'concurrent update');
  assert.deepEqual(await readdir(directory), ['Chart.yaml']);
});

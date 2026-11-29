import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { TimonelError, type DiagnosticCode } from 'timonel';
import { scaffoldProject } from '../../dist/compiler/scaffold.js';

const code = (expected: DiagnosticCode) => (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === expected;

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'timonel-scaffold-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('creates a deterministic typed project without external effects', async (t) => {
  const root = await fixture(t);
  const a = join(root, 'a');
  const b = join(root, 'b');
  const first = await scaffoldProject('commerce', a);
  const second = await scaffoldProject('commerce', b);
  assert.deepEqual(first, second);
  assert.deepEqual(first.files, [
    '.gitignore',
    'README.md',
    'package.json',
    'tsconfig.json',
    'voyage.ts',
  ]);
  assert.deepEqual(first.directories, ['.timonel-cache', 'charts', 'generated']);
  assert.ok(
    Object.isFrozen(first) && Object.isFrozen(first.files) && Object.isFrozen(first.directories),
  );
  for (const file of first.files)
    assert.deepEqual(await readFile(join(a, file)), await readFile(join(b, file)));
  for (const directory of first.directories)
    assert.deepEqual(await readdir(join(a, directory)), []);
  assert.deepEqual((await readdir(a)).sort(), [...first.files, ...first.directories].sort());
});

test('rejects malformed names and nonportable, relative or nonnormalized paths before creating files', async (t) => {
  const root = await fixture(t);
  for (const name of ['', '../bad', 'Commerce', 'a--b', 'a\n', 'a'.repeat(64)])
    await assert.rejects(scaffoldProject(name, join(root, 'candidate')), code('INVALID_INPUT'));
  for (const path of [
    'relative',
    root + '/../candidate',
    root + '/candidate/',
    root + '/bad\\name',
    root + '/NUL',
    root + '/bad\nname',
  ])
    await assert.rejects(scaffoldProject('commerce', path), code('INVALID_INPUT'));
  assert.deepEqual(await readdir(root), []);
});

test('never overwrites existing files, directories or symlinks', async (t) => {
  const root = await fixture(t);
  const existing = join(root, 'existing');
  await mkdir(existing);
  await writeFile(join(existing, 'sentinel'), 'preserve');
  const file = join(root, 'file');
  await writeFile(file, 'preserve');
  const empty = join(root, 'empty');
  await mkdir(empty);
  const linked = join(root, 'link');
  await symlink(existing, linked);
  for (const target of [existing, file, empty, linked])
    await assert.rejects(scaffoldProject('commerce', target), code('BLOCKING_FINDING'));
  assert.equal(await readFile(join(existing, 'sentinel'), 'utf8'), 'preserve');
  assert.equal(await readFile(file, 'utf8'), 'preserve');
  assert.deepEqual(await readdir(empty), []);
});

test('rejects a symlink parent and does not create missing parent directories', async (t) => {
  const root = await fixture(t);
  const external = join(root, 'external');
  await mkdir(external);
  await symlink(external, join(root, 'link'));
  await assert.rejects(
    scaffoldProject('commerce', join(root, 'link', 'child')),
    code('INVALID_INPUT'),
  );
  await assert.rejects(scaffoldProject('commerce', join(root, 'missing', 'child')));
  assert.deepEqual(await readdir(external), []);
  assert.deepEqual((await readdir(root)).sort(), ['external', 'link']);
});

test('exclusive directory reservation permits only one concurrent creator', async (t) => {
  const root = await fixture(t);
  const target = join(root, 'same');
  const results = await Promise.allSettled([
    scaffoldProject('commerce', target),
    scaffoldProject('commerce', target),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const failure = results.find((result) => result.status === 'rejected');
  assert.ok(failure && failure.status === 'rejected' && code('BLOCKING_FINDING')(failure.reason));
  assert.equal((await readdir(target)).length, 8);
});
